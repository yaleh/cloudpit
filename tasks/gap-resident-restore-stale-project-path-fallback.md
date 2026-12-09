---
id: gap-resident-restore-stale-project-path-fallback
title: resident-restore spawns with a deleted project_path and misreports it as
  provider-missing; fall back to a repo root or mark needs-rebind
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

### 背景

2026-12-09 11:44:33 CST 重启 `claudecodeui-server.service`（crash-guard 修复的部署轮，MainPID 2828470）后，启动时的 resident-restore 读数是：

```
[resident-restore] considered=16 started=5 failed=11 skipped=0 window=86400000ms max=16
```

11 条失败全部是同一句：

```
[resident-restore] could not restore session "<sessionId>": agy ACP process exited (spawn error: spawn agy ENOENT).
```

### 证据

- 11 条失败的 session id：`567f5518-7308-47d9-8e94-dc4b777c32ae`、`ac440150-5ac3-48ce-b78b-311693e5f248`、`94cc0117-73fa-4785-89d9-7f19a0e921c9`、`894d8344-e418-474b-aaa5-a0f90e11818d`、`06ff87ee-40fe-49c2-8ef8-345d345a311e`、`e9cf9ffe-8f35-41f3-bbe7-fd428126e485`、`4e1755e0-6150-4909-94ab-46939c6c12cd`、`cfa9b285-90be-4c5d-a92b-6155670b865b`、`e15c32f0-2de6-4007-8da2-ab2ce4c39bc9`、`ba18925c-3f5c-42a9-ae9f-a198b564b8ee`、`186a22ad-3a78-4431-90fc-4e744080267f`。
- `~/.cloudpit/auth.db` 的 `sessions` 表：以上 11/11 行的 `project_path` 都是 `/data/home/yale/work/claudecodeui-worktrees/gap-agy-acp-turn-step-budget`；该目录已随对应任务清理，`os.path.exists(path) = False`。
- 误报链：Node `child_process.spawn` 在 `cwd` 不存在时 errno=ENOENT；`server/modules/providers/list/agy/acp/agy-acp-connection.ts:182` 把该 errno 包成 `spawn error: …`，`:497` 再包成 `agy ACP process exited (...)`。日志因此把「项目目录不存在」读成「agy 缺失」。
- 反证 agy 并未缺失：`/home/yale/.local/bin/agy` 是 ELF 可执行文件，`agy --version` = `1.5.27`；服务进程 `/proc/2828470/environ` 的 `PATH` 含 `/home/yale/.local/bin`；同一轮有 3 个 agy 会话成功恢复（它们的 cwd 有效）。
- 代码接线读数：`server/modules/session-hosts/resident-restore.service.ts:218` 只把 `errorMessage(error)` 记入 `failed`；`RestorableResidentSession` 只有 4 个字段（`appSessionId` / `provider` / `providerSessionId` / `lastActiveAt`），`server/modules/database/repositories/sessions/sessions.db.ts:1082` 的 SELECT 不取 `project_path`；cwd 要等到 provider 启动链才由 `server/modules/providers/services/provider-runtime.service.ts` 的 `resolveResidentLaunchOptions` 从 `project_path` 解析，再经 `server/modules/providers/list/agy/host/agy-host-driver.provider.ts` → `server/modules/providers/list/agy/acp/agy-acp-process.ts:69` 传入 spawn。

### 要求

1. 在 restore 起点或启动链内，对会话的 `project_path` 做存在性校验；目录不存在时不得直接 spawn。
2. 缺目录时给出明确、可机读的处置，二选一（实现取一种并在完成记录写明）：
   - 回退到该 project 当前有效的根目录（或仓库根）后继续恢复；或
   - 把会话标记为 `needs-rebind`，在 outcome / API / 状态面提供一个可读字段（字段名 + 值）。
3. 错误读数不得误报：缺目录情形的 `failed.reason` 或标记必须含稳定码 `project-path-missing`（或 `needs-rebind`），不得以 `spawn agy ENOENT` / `agy ACP process exited` 作为该情形的唯一读数。
4. 失败隔离与既有行为不变：单条失败不影响后续候选；cwd 有效的会话照常恢复。
5. 判据必须能在 Claude 会话里单文件直跑（`bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test <file>`），不跑全量 suite。

## AC

- [x] AC1 **缺目录不进入 spawn**：在 `server/modules/session-hosts/tests/resident-restore.service.test.ts` 增加用例；注入 `listRestorableResidentSessions` 返回一条 `project_path` 指向不存在目录的候选，`startResidentSession` 用记录调用的 seam；断言该候选**没有**调用 `startResidentSession`（或调用前已被预检拒绝）。判据命令 `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-restore.service.test.ts` 退出 0 且输出 `fail 0`。
- [x] AC2 **红→绿双向**：同一条夹具，在修复前 wiring（或临时注释掉守卫）上实测 `failed` 的 reason 含 `spawn`/`ENOENT`（红态基线）；修复后同夹具得到 `needs-rebind` 或回退成功。两读都必须由判据打印。
- [x] AC3 **可机读标记/回退目标**：判据逐字断言字段名与值——例如 `outcome.failed[i].reason === 'project-path-missing: <path>'` 或 `outcome.skipped[i].reason === 'needs-rebind'`；若选择回退，断言 `startResidentSession` 收到的 cwd 等于声明的回退根。
- [x] AC4 **负控**：`project_path` 存在（临时真实目录）的候选仍恢复成功；既有 cwd 有效臂不变（既有测试全绿）。
- [x] AC5 **真实运行读数**：重启服务或触发一次 restore，贴 `[resident-restore] considered=… started=… failed=… skipped=…` 与至少一条缺目录会话的字段/值；11 条陈旧会话不再以 `spawn agy ENOENT` 计入 failed（或给出回退后的 cwd）。
- [x] AC6 **仓库门与范围**：`npm run typecheck` 退出 0；`npm run lint` 退出 0；`git diff --name-only $(git merge-base HEAD develop)` 每一行都在 `## Touches` 内。

## DoD

- 真实运行读数（AC5）与红/绿判据读数（AC2）全部贴进 Evidence；不得用 transcript 或「看起来对」代替。
- 诚实边界：`needs-rebind` 只表达「该会话需要重新绑定项目」，不自动迁移或删除会话；若选择回退，必须写明目标根是 project root 还是 repo root，不得静默猜一个目录。
- 失败隔离不变：一条坏会话不影响其后候选。
- 若实现必须落在 `## Touches` 之外的接线文件（例如 host driver、新建类型文件或 module index），先用 `task_write` 登记再改。
- 可复现性：判据单文件直跑；全量 suite 由 driver 的机械 fan-in 执行，不在会话内跑。

## Touches

- server/modules/session-hosts/resident-restore.service.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/index.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/list/agy/acp/agy-acp-process.ts
- server/modules/providers/list/agy/acp/agy-acp-connection.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/session-hosts/tests/resident-restore.service.test.ts
- tasks/gap-resident-restore-stale-project-path-fallback.md

## Evidence

完成记录（2026-12-09，worktree `/data/home/yale/work/claudecodeui-worktrees/gap-resident-restore-stale-project-path-fallback`，branch `task/gap-resident-restore-stale-project-path-fallback`，commit `09e2befda`）。

实现选择：**needs-rebind（不做静默回退）**。`project_path` 存在（含 `null`，即行本身没有 project 目录）的候选照旧恢复；目录不存在的候选不进入 `startResidentSession`，`outcome.skipped` 记录 `reason: 'needs-rebind'` 与 `projectPath`（缺失目录），日志逐条打印 `[resident-restore] session "<id>" needs-rebind: project directory "<path>" is missing`。该标记只表达「该会话需要重新绑定项目」，不迁移、不删除 session 行，也不猜一个回退根。

### AC1 缺目录不进入 spawn

判据（worktree 内，退出 0）：

```
bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-restore.service.test.ts
```

读数：

```
restore-rebind-ac1 calls=0 skipped=[{"appSessionId":"deleted-project","reason":"needs-rebind","projectPath":"/tmp/resident-restore-missing-468737-1796790479658-akra72gr46i"}] failed=[]
✔ AC1: a candidate whose project directory is gone is skipped before the launch seam
ℹ tests 9
ℹ pass 9
ℹ fail 0
```

`calls=0` 即该候选没有调用 `startResidentSession`；`fail 0`。

### AC2 红→绿双向

同一夹具（`projectPath` 指向不存在目录），先以 `pathExists: () => true` 复现修复前的 wiring（无守卫），让它走真实 `child_process.spawn` 的缺失 cwd 失败；再以 shipped 守卫（真实文件系统）跑同夹具。判据打印两读：

```
restore-rebind-red calls=1 failed=[{"appSessionId":"deleted-project","reason":"agy ACP process exited (spawn error: spawn agy ENOENT)."}]
restore-rebind-green calls=0 skipped=[{"appSessionId":"deleted-project","reason":"needs-rebind","projectPath":"/tmp/resident-restore-missing-468737-1796790479658-0phodaci7t4m"}] failed=[]
✔ AC2: deleted project path — pre-fix wiring reports spawn/ENOENT, fixed wiring reports needs-rebind
```

红态 reason 含 `spawn`/`ENOENT`（就是原缺陷日志的 `agy ACP process exited (spawn error: spawn agy ENOENT)`）；绿态同夹具得到 `needs-rebind` 且 launch 调用为 0。

### AC3 可机读标记

判据逐字断言字段名与值：

```
restore-rebind-ac3 skipped=[{"appSessionId":"deleted-project","reason":"needs-rebind","projectPath":"/tmp/resident-restore-missing-468737-1796790479665-57sw77duvd7"}]
✔ AC3: the needs-rebind marker is machine-readable — stable reason plus projectPath field
```

断言 `entry.reason === 'needs-rebind'`、`entry.projectPath === <缺失目录>`，并 `deepEqual(entry, { appSessionId: 'deleted-project', reason: 'needs-rebind', projectPath })`。稳定码是 `needs-rebind`，可读字段是 `projectPath`。

### AC4 负控

`project_path` 指向临时真实目录的两个候选仍恢复：

```
restore-rebind-ac4 calls=live-project,live-project-2 skipped=[] failed=[]
✔ AC4: a candidate whose project directory exists still restores
```

既有 cwd 有效臂（store 查询、排序、窗口、limit、隔离）同一文件全绿：`tests 9 / pass 9 / fail 0`。

### AC5 真实运行读数

把线上库 `~/.cloudpit/auth.db` 复制到 `/tmp/ac5-restore-copy.db`，用 shipped store 查询 + shipped restore pass 跑一次 restore（launch seam 记录调用，不启动模型进程）：

```
DATABASE_PATH=/tmp/ac5-restore-copy.db npx tsx --tsconfig server/tsconfig.json /tmp/ac5-real-run.ts
```

读数（节选）：

```
[resident-restore] session "567f5518-7308-47d9-8e94-dc4b777c32ae" needs-rebind: project directory "/data/home/yale/work/claudecodeui-worktrees/gap-agy-acp-turn-step-budget" is missing
...（共 11 条，全部同一 project 目录）...
[resident-restore] considered=33 started=19 failed=0 skipped=14 window=86400000ms max=64
AC5 REAL-RUN summary: considered=33 started=19 failed=0 skipped=14
AC5 REAL-RUN stale-skipped=[{"appSessionId":"567f5518-7308-47d9-8e94-dc4b777c32ae","reason":"needs-rebind","projectPath":"/data/home/yale/work/claudecodeui-worktrees/gap-agy-acp-turn-step-budget"}, ... 共 11 条 ...]
AC5 REAL-RUN stale-failed=[]
AC5 REAL-RUN PASS: all 11 stale sessions are needs-rebind with a projectPath field; no spawn/ENOENT failures
```

11 条陈旧 session（8f5518、ac440150、94cc0117、894d8344、06ff87ee、e9cf9ffe、4e1755e0、cfa9b285、e15c32f0、ba18925c、186a22ad）全部进入 `skipped` 且 `reason=needs-rebind`、`projectPath` 为缺失目录；`failed=0`，不再以 `spawn agy ENOENT` 计入 failed。

### AC6 仓库门与范围

- `npm run typecheck` 退出 0（三段 tsc 全部通过）。
- `npm run lint` 退出 0。
- `git diff --name-only 948a8a727bdf89267f4f7f7946f85bfe19ac0356`（merge-base with develop）：

```
server/index.ts
server/modules/database/repositories/sessions/sessions.db.ts
server/modules/session-hosts/resident-restore.service.ts
server/modules/session-hosts/tests/resident-restore.service.test.ts
```

四行全部在 `## Touches` 内。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只在 resident-restore 候选选择里增加 project_path 存在性预检，未引入或测量依赖图（L_D）与目标图（L_G）读数。

## Blocker

**2026-12-09T04:38:33.717Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/index.ts 2993→2996 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：3c332c4b-ded6-4860-8be5-878de5102ef0
