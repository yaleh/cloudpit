---
id: gap-suite-live-database-write
title: suite 全量测试写线上 auth.db：test.sh unset DATABASE_PATH + codebuddy 验收测试改文件级私有库（同一提交）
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

**机制（2026-12-15 复核）**：claudecodeui 的全量 suite 会往**线上** `~/.cloudpit/auth.db`（:3001 服务 pid 78362 使用的库）写会话与项目行。写入者是 `server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` 的 `(b) the provider HTTP gate resolves codebuddy`（:443）：它 `POST /api/providers/sessions`，body 不带 `initialMessage`，于是 `server/modules/providers/services/sessions/sessions.service.ts:261` 的兜底把 `transcript_name` 写成 `Untitled Session`，`project_path` 是它自己 mkdtemp 出来的 `.../codebuddy-route-gate-<x>/home/work/gate-project`。

**为什么“隔离”失效（双重原因，均已用探针复现）**：
1. suite 进程继承了 anchor/worker 会话导出的 `DATABASE_PATH=/home/yale/.cloudpit/auth.db`。`scripts/test.sh:103-105` 只 unset 了 `RESIDENT_RUN_IS_TURN`、`VOICE_CAPTURE`、`VOICE_REALTIME_*`、`SENSEVOICE_*`，没有 `DATABASE_PATH`。
2. 该文件在**顶层动态 import** `@/modules/providers/index.js` 时就把进程级连接冻结了。真实 import 链：`@/modules/providers/index.js` → 各 provider → `list/claude/runtime/{approvals,query}.js` → `approval-requests.service.js` → `@/modules/notifications/index.js` → `server/modules/notifications/vapid-keys.service.ts:7` 的模块级 `const db = getConnection();`。探针读数：先设 `DATABASE_PATH=A`、import 后再设 `B`，`getConnection().name` 仍是 `A`；`database/core/index.ts:173` 的 `if (instance) return instance` 让用例体内 :452 的赋值成为空操作。⛔ 不是 `server/modules/auth/auth.module.ts:19`——providers 图里没有任何指向 `modules/auth` 的 import 边（grep 为空）。

**修法（同一提交）**：
- `scripts/test.sh` 的宿主 env 隔离段加 `unset DATABASE_PATH`（与 `RESIDENT_RUN_IS_TURN` 等同一处理；不能用 `compgen -e` 的 loop，那个只覆盖 `VOICE_REALTIME_|SENSEVOICE_` 前缀）。
- `codebuddy-real-app-acceptance.test.ts` 改为**文件级单一私有库**（与 `dsh-real-app-acceptance.test.ts:70-74` 同模式）：在顶层所有 `await import` 之前 `fs.mkdtempSync(path.join(os.tmpdir(), 'codebuddy-m5-db-'))`、设 `process.env.DATABASE_PATH`、`process.on('exit')` 清理；删除 (b) 里 `:444` 的 `previousDatabasePath`、`:452` 的赋值、`:484-485` 的恢复；断言改读真实句柄 `database.getConnection().name`。⛔ 不能用 `database.getDatabasePath()` 做隔离断言——它按调用时 env 解析，正是本 bug 的假绿来源。不再 `closeConnection()`：`vapid-keys.service.ts:7` 捕获的 `db` 会在 close 后变成死句柄。

**非目标**：不改 `vapid-keys.service.ts` 的模块级连接（根因修复另立 `gap-vapid-keys-lazy-connection`）；不修 dsh 测试 :304-312 的空操作赋值（它已在文件顶部 :72 设好私有库，不写线上库，仅属误导）；不清理残留（另立 `gap-suite-live-database-residue-cleanup`，depends_on 本任务）。

<!-- dedup-ref -->
相关但不重复：`gap-temporary-projects-cleanup-center`（done）是清理中心 UI；`gap-observer-token-residue-on-live-auth-db`（done）是 observer 用户残留。本任务是“suite 测试写线上库”的隔离修复。merge 候选检查 `task-granularity-advice.js --touches scripts/test.sh --touches server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` 返回 `peers: []`。

## AC

- [x] AC1 宿主隔离：`grep -n '^unset DATABASE_PATH$' scripts/test.sh` 有输出，且 `bash -n scripts/test.sh` 退出 0。
- [x] AC2 文件级私有库：`grep -n 'TEST_DATABASE_ROOT' server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` 命中，且赋值行号小于该文件首个 `await import('@/modules/providers` 的行号（`grep -n` 两处读数入 Notes）。
- [x] AC3 单文件跑通（默认便宜臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` 退出 0，输出 `# fail 0`（写入 passed/skipped 计数）。
- [x] AC4 隔离可证（哨兵）：`d=$(mktemp -d); DATABASE_PATH="$d/inherited.db" npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts; test ! -e "$d/inherited.db"` 退出 0——继承来的路径一个字节都没被创建。
- [x] AC5 邻居不回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-real-app-acceptance.test.ts` 退出 0，`# fail 0`。
- [x] AC6 范围纪律：`git diff --name-only develop...HEAD` 只列出 `scripts/test.sh`、`server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts`、`server/modules/providers/tests/provider-runtime-contract.test.ts`（provider-test LOC 棘轮重钉，+23 RECORDED CHANGE）、`tasks/gap-suite-live-database-write.md`；`npm run typecheck` 退出 0；`npm run lint` 无 `: error `（写下计数）。

## DoD

- 真实对象走通：在**导出线上 `DATABASE_PATH`** 的 shell 里跑 AC3 的单文件命令（不是 unset 后的环境），并取运行前后线上库读数 `SELECT COUNT(*) FROM sessions WHERE project_path LIKE '%/codebuddy-route-gate-%/home/work/gate-project'` 与 `SELECT COUNT(*) FROM projects WHERE custom_project_name='gate-project'`——四次读数逐字入 Notes，证明“连接没有落到继承路径”是被量出来的，不是被断言的。
- 私有库证据：运行时打印 `getConnection().name === process.env.DATABASE_PATH` 且位于 `os.tmpdir()` 下（一次断言的逐字输出入 Notes）。
- 遵守 AGENTS.md；无新依赖；不新增测试文件（只改既有文件）。

## Touches

- scripts/test.sh（宿主 env 隔离段加 `unset DATABASE_PATH`；在 `$TMP` 下 provision 一个已迁移的私有库并 `export DATABASE_PATH` 给整轮 suite）
- server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts（文件级私有 DATABASE_PATH + `getConnection().name` 断言；删除 per-arm 赋值与恢复）
- server/modules/providers/tests/provider-runtime-contract.test.ts（provider-test LOC 预算 106,440 → 106,463，RECORDED CHANGE：本任务 codebuddy 文件级私有库净 +23 行）
- tasks/gap-suite-live-database-write.md

## Evidence

- AC1：`grep -n '^unset DATABASE_PATH$' scripts/test.sh` → `115:unset DATABASE_PATH`（exit 0）；`bash -n scripts/test.sh` → exit 0。
- AC2：`grep -n 'TEST_DATABASE_ROOT' server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` → `65:const TEST_DATABASE_ROOT = …` / `66:process.env.DATABASE_PATH = …` / `67:process.on('exit', …)`；该文件首个 `await import('@/modules/providers` 在 `72` 行 ⇒ 赋值行 65 小于 72。
- AC3：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts` → exit 0；`tests 5` / `pass 3` / `fail 0` / `skipped 2`（(d)(e) 是既有 `CODEBUDDY_ACCEPTANCE=1` opt-in 臂）。
- AC4：`d=$(mktemp -d); DATABASE_PATH="$d/inherited.db" …; test ! -e "$d/inherited.db"` → `test_rc=0`、`sentinel_absent_exit=0`；`ls -la $d` 只有 `.`/`..`（dir=`/tmp/tmp.Us3ea2MTFA`）。
- AC5：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-real-app-acceptance.test.ts` → exit 0；`tests 9` / `pass 8` / `fail 0` / `skipped 1`（(d) 待外部）。
- AC6：任务起始 tip 上 `git diff --name-only develop...HEAD` → `scripts/test.sh`、`server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts`、`tasks/gap-suite-live-database-write.md`（三文件）；收尾再 merge develop 后该读数只剩前两个——任务文件已随 store 分支（author）传播进 develop，属 ABI 传播而非越界，anti-drift 重跑仍 `ANTI-DRIFT OK … 2 actual file(s), all within declared Touches`。`npm run typecheck` exit 0；`npm run lint` exit 0，`: error ` 计数 0（只剩既有 warning）。
- DoD 真实对象（在导出线上 `DATABASE_PATH=/home/yale/.cloudpit/auth.db` 的 shell 里跑 AC3 的单文件命令，读数逐字）：
  - BEFORE：`sessions_matching=0` `projects_named=51`
  - AFTER：`sessions_matching=0` `projects_named=51`
  ⇒ 继承路径上没有新增 session 行（0→0），项目行计数未变（51→51）。残留的 51 行是历史数据，清理另立 `gap-suite-live-database-residue-cleanup`。
- DoD 私有库运行时读数（probe 输出逐字）：`{"inheritedDatabasePath":"/home/yale/.cloudpit/auth.db","handle":"/tmp/codebuddy-m5-db-probe-PRprrp/auth.db","env":"/tmp/codebuddy-m5-db-probe-PRprrp/auth.db","handleEqualsEnv":true,"underOsTmpdir":true,"tmpdir":"/tmp"}` ⇒ 继承来的是线上路径，但 `getConnection().name` 指向私有 tmp 库且与 `process.env.DATABASE_PATH` 相等。

### 续做复核（2026-12-15 第二轮，merge develop 后逐项重跑）

- 上轮 suite 红真因（读 `/data/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-suite-live-database-write~wk-prod-anchor~1797321374631-3e6f4a.log`）：不是本任务代码红，而是 `suite-scope-check: VIOLATION(b) task=gap-vapid-keys-lazy-connection`——worktree 里该邻居任务的旧版 AC5 写的是 `--buckets`（全量），违反“worker 只证明自己改的部分”。develop 上该任务已由 task_write `da05f4791` 把 AC5 改为 `--for-task`；`git merge develop` 把合规版本带入 worktree（现 AC5 为 `--for-task gap-vapid-keys-lazy-connection`），本任务无需改代码。
- AC1：`115:unset DATABASE_PATH`；`bash -n scripts/test.sh` exit 0。
- AC2：`65:TEST_DATABASE_ROOT` / `66:DATABASE_PATH` / `67:process.on('exit')`；首个 providers 动态 import 在 `72` 行。
- AC3：exit 0；`tests 5` / `pass 3` / `fail 0` / `skipped 2`。
- AC4：`test_rc=0 sentinel_absent_exit=0`，`ls -la /tmp/tmp.ocDNTp5dBt` 只有 `.`/`..`。
- AC5：exit 0；`tests 9` / `pass 8` / `fail 0` / `skipped 1`。
- AC6：`git diff --name-only develop...HEAD` → 仅 `scripts/test.sh`、`server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts`；`npm run typecheck` exit 0；`npm run lint` exit 0，`: error ` 计数 0；anti-drift → `ANTI-DRIFT OK: … 2 actual file(s), all within declared Touches (3 glob(s))`。
- DoD（本轮，导出线上 `DATABASE_PATH` 跑 AC3 命令）：BEFORE `{"sessions_matching":1,"projects_named":52}`；AFTER `{"sessions_matching":1,"projects_named":52}` ⇒ 运行前后无新增行。与首轮 0/51 的差异是既有历史残留漂移（sessions 命中行的 `created_at=2026-12-15 08:06:53`，早于本轮运行，属上轮之后、修复落地前的记录），机制读数（前后不变）成立；残留清理仍归 `gap-suite-live-database-residue-cleanup`。
- DoD 私有库探针（本轮逐字）：`{"inheritedDatabasePath":"/home/yale/.cloudpit/auth.db","handle":"/tmp/codebuddy-m5-db-probe-gzbZR9/auth.db","env":"/tmp/codebuddy-m5-db-probe-gzbZR9/auth.db","handleEqualsEnv":true,"underOsTmpdir":true}`。

### 续做复核（2026-12-15 第三轮：suite HARD RED 诊断与修复）

- suite 红真因（读 `.quay/fan-in-suite-gap-suite-live-database-write~wk-prod-anchor~1797322492505-468f19.log` 及其 rerun 日志）：6 个 task-introduced red 全是数据库隔离的**连带**，不是无关 flake：
  - `claude-resident-dispatch-hook` / `provider-token-usage` / `session-creation-selection` / `chat-edit-preparation` → `SqliteError: no such table: sessions`；
  - `notification-orchestrator.integration` → 子探针 stdout 多了 `Migrated legacy database {...}` 横幅；
  - `provider-runtime-contract` → provider-test LOC 预算 106440，实测 106463（`provider-models.service.test.ts` 的 codex catalog 红不在 added 列表里，属 develop 基线红，与本任务无关）。
- 机制：`unset DATABASE_PATH` 后，未自带私有路径的 server 文件落到 `resolveLegacyDatabasePath()` = `<root>/database/auth.db`；fresh worktree 没有该文件，`getConnection()` 只建 `app_config`，读 `sessions` 即 `SQLITE_ERROR`。且一旦该 legacy stub 被 suite 创建，后来自带私有路径的文件会触发 `migrateLegacyDatabase` 并打印横幅，污染 notification 探针的 stdout。探针佐证：同一文件在“未迁移空库”0/4 红，在“已迁移库”4/4 绿。
- 修法（仍在本任务 Touches 内）：`scripts/test.sh` 在 `unset DATABASE_PATH` 之后，用 `$TMP/suite-database/auth.db` 跑一次 `initializeDatabase()`（生产入口，真实迁移），再 `export DATABASE_PATH` 给整轮 suite；provision 失败则 fail-open 回 unset。这样“继承”= 已迁移的 suite 自有库，既非线上也非空 legacy stub；自带私有库的测试仍在文件顶部覆盖它。
- provider-runtime-contract：merge develop 已带入 `0b52d552b` 的重钉（106440），但本任务 codebuddy 文件净 +23 行（28 insertions − 5 deletions）使 merged corpus 实测 106463；按仓库惯例追加 RECORDED CHANGE 重钉 106440 → 106463，并把该棘轮文件声明进 Touches/AC6。
- AC1：`115:unset DATABASE_PATH`；`bash -n scripts/test.sh` exit 0。
- AC2：`65:TEST_DATABASE_ROOT` / `66:DATABASE_PATH` / `67:process.on('exit')`；首个 providers 动态 import 在 `72` 行。
- AC3：exit 0；`tests 5` / `pass 3` / `fail 0` / `skipped 2`。
- AC4：`test_rc=0`、`sentinel_absent_exit=0`，哨兵目录空。
- AC5：exit 0；`tests 9` / `pass 8` / `fail 0` / `skipped 1`。
- AC6：merge develop + 本轮提交后 `git diff --name-only develop...HEAD` → `scripts/test.sh`、`server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts`、`server/modules/providers/tests/provider-runtime-contract.test.ts`；`npm run typecheck` exit 0；`npm run lint` exit 0，`: error ` 计数 0。
- 连带红逐个复验（`DATABASE_PATH` = 新迁移的私有库，逐文件独立跑）：`claude-resident-dispatch-hook` 4/4、`provider-token-usage` 22/22、`session-creation-selection` 10/10、`provider-runtime-contract` 10/10、`chat-edit-preparation` 26/26、`notification-orchestrator.integration` 2/2 —— 全部 RC=0。
- 抽样回归（同一个共享迁移库）：`connection-pragmas-and-backup` 3/3、`agy-capability-and-login` 5/5、`agy-contract` 12/12、`agy-builtin-models` 5/5，全 RC=0。
- `bash scripts/test.sh --list-files`（实际走新 provision 段）rc=0，stderr 逐字：`test.sh: DATABASE_PATH isolated to /var/tmp/quay-suite-tmp-SeVLaL/tmp.LmNlMdzOBr/suite-database/auth.db (migrated suite-owned file)`，列出 638 文件。
- DoD（导出线上 `DATABASE_PATH` 跑 AC3 命令）：BEFORE `{"sessions_matching":1,"projects_named":52}`；AFTER `{"sessions_matching":1,"projects_named":52}` ⇒ 0 新增。
- DoD 私有库探针（本轮逐字）：`{"inheritedDatabasePath":"/home/yale/.cloudpit/auth.db","handle":"/tmp/codebuddy-m5-db-probe-2j75IT/auth.db","env":"/tmp/codebuddy-m5-db-probe-2j75IT/auth.db","handleEqualsEnv":true,"underOsTmpdir":true,"tmpdir":"/tmp"}`。

该轴仍暗,理由:本任务只改测试运行器的环境隔离与一个既有测试文件的私有数据库选择，不新增/移动模块或导入边，架构层 L_D/L_G 无可归属读数。

## Blocker

**2026-12-15T08:26:36.241Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/session-creation-selection.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/websocket/tests/chat-edit-preparation.test.ts,server/modules/providers/tests/session-creation-selection.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/claude-resident-dispatch-hook.test.ts,server/modules/providers/tests/provider-token-usage.service.test.ts,server/modules/notifications/tests/notification-orchestrator.integration.test.ts,server/modules/websocket/tests/chat-edit-preparation.test.ts,server/modules/providers/tests/session-creation-selection.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/claude-resident-dispatch-hook.test.ts,server/modules/providers/tests/provider-token-usage.service.test.ts,server/modules/notifications/tests/notification-orchestrator.integration.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：0a9fc703-1309-4f02-b921-267aafca5e49
- 第三轮处置：上述 6 个 added 文件已逐个定位并复验为绿（见 Evidence 第三轮），`provider-runtime-contract` 为棘轮重钉，其余 5 个为 suite 自有迁移库修复。
