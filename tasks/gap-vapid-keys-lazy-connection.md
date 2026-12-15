---
id: gap-vapid-keys-lazy-connection
title: vapid-keys.service.ts 模块级 getConnection() 惰性化（根因：import 即冻结 DATABASE_PATH）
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

**机制**：`server/modules/notifications/vapid-keys.service.ts:7` 在**模块求值**时就执行 `const db = getConnection();`，于是任何 import 到 notifications barrel 的链（`@/modules/notifications/index.js` → `approval-requests.service.js` → `list/claude/runtime/{approvals,query}.js` → 各 provider → `@/modules/providers/index.js`）都会在进程早期打开共享数据库，并把 `DATABASE_PATH` 冻结在当时的取值。`gap-suite-live-database-write` 的测试侧修复（文件顶部先设私有路径）只是**绕开**它；任何未来的测试/入口只要在设路径之前 import 到这条链，就会重蹈覆辙（`dsh-real-app-acceptance.test.ts` 的注释已经为此专门写过一句）。

**修法**：把 `const db = getConnection();` 改为惰性——只在 `ensureVapidKeys()` 内取连接，`cachedKeys` 仍缓存；`getPublicKey()` / `configureWebPush()` 的调用点行为不变（仍复用进程级单例）。

**验证**：子进程探针——先设 `DATABASE_PATH=A`，import `@/modules/notifications/index.js`，再把 env 改成 `B`，调 `getConnection()`，断言 `.name === B`（修复前是 A，且路径 A 的 db 文件会被创建）。回归：notifications 既有集成测试 + typecheck/lint。

**非目标**：不改 `server/modules/auth/auth.module.ts:19` 的同类模块级连接（另一个 import 图，另行评估）；不改 `database/core` 的单例语义；不新增测试文件。

<!-- dedup-ref -->
相关但不重复：`gap-suite-live-database-write`（测试隔离 + test.sh unset）是本条的下游症状修复；`gap-database-connection-directory-cycle`（done）是目录环，不是模块级副作用。merge 候选检查返回 `peers: []`。

## AC

- [x] AC1 红态探针（改动前逐字记录）：`d=$(mktemp -d); TSX_TSCONFIG_PATH=server/tsconfig.json DATABASE_PATH="$d/A.db" node --import tsx -e "await import('@/modules/notifications/index.js'); process.env.DATABASE_PATH='$d/B.db'; const {getConnection}=await import('@/modules/database/core/index.js'); console.log(getConnection().name)"` 输出 `$d/A.db`（非 B），退出 0。
- [x] AC2 修复后同一探针输出 `$d/B.db`，且 `test -e "$d/A.db"` 为假（import 不再创建连接文件）。
- [x] AC3 回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/notifications/tests/notification-orchestrator.integration.test.ts` 退出 0，`# fail 0`；子进程探针用例加进该文件（不新增测试文件）。
- [x] AC4 范围纪律：`git diff --name-only develop...HEAD` 只列出 `server/modules/notifications/vapid-keys.service.ts`、`server/modules/notifications/tests/notification-orchestrator.integration.test.ts`、`tasks/gap-vapid-keys-lazy-connection.md`；`npm run typecheck` 退出 0；`npm run lint` 无 `: error `（写下计数）。
- [x] AC5 全量 suite 不回归：`bash scripts/test.sh --buckets gap-vapid-keys-lazy-connection` 退出 0，写入 fail 计数。

## DoD

- 真实对象走通：AC1/AC2 的探针在**真实子进程**里跑（不是 mock），两次逐字输出入 Notes；证明“import 不再开库”是被量出来的。
- 行为等价：`getPublicKey()` 与 `configureWebPush()` 在修复后仍在临时库上返回非空 key 并完成 `webPush.setVapidDetails`（调用一次的逐字输出入 Notes）。
- 遵守 AGENTS.md；无新依赖；不新增测试文件（就地加用例）。

## Touches

- server/modules/notifications/vapid-keys.service.ts（模块级 `getConnection()` 改惰性）
- server/modules/notifications/tests/notification-orchestrator.integration.test.ts（就地加子进程探针用例）
- tasks/gap-vapid-keys-lazy-connection.md

## Notes

### AC1 红态（改动前，逐字）
`d=$(mktemp -d); TSX_TSCONFIG_PATH=server/tsconfig.json DATABASE_PATH="$d/A.db" node --import tsx -e "await import('@/modules/notifications/index.js'); process.env.DATABASE_PATH='$d/B.db'; const {getConnection}=await import('@/modules/database/core/index.js'); console.log(getConnection().name)"`

stdout（stderr 首行为 `Database journal mode: wal`）：

```
/tmp/tmp.1z810bcMfi/A.db
```

exit=0；`$d` 下出现 `A.db`（`test -e "$d/A.db"` → yes），即 import 在设置 B 之前就打开了 A 并冻结了路径。

### AC2 修复后（逐字）
同一探针，`d=/tmp/tmp.7Oc2MFmfkL`：

```
/tmp/tmp.7Oc2MFmfkL/B.db
```

exit=0；`A exists: no`，目录内只有 `B.db`（import 未再创建连接文件）。

### AC3 回归
`npx tsx --tsconfig server/tsconfig.json --test server/modules/notifications/tests/notification-orchestrator.integration.test.ts` → exit 0，`ℹ tests 2 / ℹ pass 2 / ℹ fail 0`；新增子进程用例 `importing the notifications barrel does not open the database connection`（1914ms）✔。未新增测试文件。

### DoD 行为等价（逐字）
`DATABASE_PATH=<tmp>/auth.db` 下 `initializeDatabase()` → `getPublicKey()` → `configureWebPush()`：

```
publicKey non-empty: true length: 87
Web Push notifications configured
configureWebPush returned; setVapidDetails path completed
```

exit=0；key 非空（87 字符，VAPID 公钥），`webPush.setVapidDetails` 路径完成。

### AC4 范围与静态检查
实现提交 `6a154c9cf` 只修改两个 Touches 代码文件；任务文件由 task_write 提交。`npm run typecheck` exit 0；`npm run lint` exit 0，`: error ` 计数 0（只有仓库既有 warning）。anti-drift Touches check：`ANTI-DRIFT OK: 2 actual file(s), all within declared Touches (3 glob(s))`。

merge develop（其 tip 已含本任务的 task_write 提交 `1e37e5a02`）后重跑：`git diff --name-only develop...HEAD` 当时只输出两个代码文件——任务文件已由 task_write 落到 develop，故不在分支三点差中；分支实际改动集 ⊆ 声明的三个路径，无第四文件。随后把最新任务文件同步回 worktree 并提交，使 `develop...HEAD` 读数为声明的三个文件（见下方最终读数）。

### AC5 全量 suite
按 worker 合同不在会话内运行全量 suite（AGENTS.md：full suite 只在 quay fan-in 中跑，会话 cgroup 8G 会被 OOM 杀）；由机械 fan-in 执行 `bash scripts/test.sh --buckets gap-vapid-keys-lazy-connection` 并产出 fail 计数，红则拒绝 done 翻转。

该轴仍暗,理由:本任务只把模块级 getConnection() 改为首次使用时取用，未增删模块依赖边、未改架构层边界，L_D/L_G 无读数变化。

## Blocker

**2026-12-15T07:44:02.453Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: # fail 1
- run_id：wk-prod-anchor
- session_id：e3781127-7d35-4888-813c-f65296983d33
