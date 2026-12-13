---
id: gap-server-bootstrap-phase-explicit
title: Make the server bootstrap an explicit pre-evaluation phase
status: ready
labels:
  - gap
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-server-bootstrap-import-elision
---
## Proposal

2026-12-13 的注册页事故暴露的不是一行 import，而是一个架构缺口：`server/index.ts` 的 bootstrap（读 `.env`、解析 data root、设置 `DATABASE_PATH`）是**模块求值的副作用**，其正确性依赖「load-env 在 import 图里先求值」这一约定。ESM 里入口模块体的语句晚于所有静态 import 求值，所以「写在第一行」并不能保证；tsc 的 import elision 又能把这条约定悄悄删掉（见 `gap-server-bootstrap-import-elision`）。`process.env.DATABASE_PATH` 这个 ambient 全局让任何模块都能在求值期读到未初始化的值，`server/modules/database/core/index.ts` 的 `resolveDatabasePath()` 正是这样回落到 `dist-server/database/auth.db`。

本任务把 bootstrap 提升为**语言级保证 + 显式数据**，使该类 bug 不可表达：

1. 入口拆成两段：`server/index.ts` 只做 `import './load-env.js'; await import('./main.js');`（副作用 import 不可消除，dynamic import 的求值必然晚于它）；`server/main.ts` 承载原组合根（当前 758 行）。
2. 数据根显式传递：`createDatabaseModule({ databasePath })`，`server/modules/database/core/index.ts` 不再在求值期读 `process.env.DATABASE_PATH`；`process.env` 只在最外层 bootstrap 读一次，解析结果作为组合输入往下传。
3. 判据覆盖 emit 与运行时：转译入口断言首条 import；以临时 HOME 求值 `main.ts`（导出 `main()`，不自动启动）后断言 `getDatabasePath()` 是临时根；变异测试（删 bootstrap / 改成 named import / 把 dynamic import 提前）必须红。

<!-- dedup-ref --> 依赖 `gap-server-bootstrap-import-elision`（P0 先恢复生产可用并补 emit 判据）；本任务在其之上做结构性收口，不改讨论 lane 的装配（`gap-discussion-lane-session-route-readonly-contract` 仍独立）。

## Plan

1. 入口拆分：把 `server/index.ts` 的现有内容原样移到 `server/main.ts`，导出一个 `main()`（或等价的启动函数），由 `server/index.ts` 的 stub 调用；stub 的静态 import 只有 `./load-env.js`，其余用 `await import('./main.js')`。保持 `startServer` 的既有调用时机与信号处理。
2. 显式依赖：`server/load-env.ts` 保留 `DATA_ROOTS` 作为解析结果的唯一边界；`server/modules/database/index.ts` 的 `createDatabaseModule` 接收 `{ databasePath }` 并传给 `core`；`core` 的 `resolveDatabasePath` / `getDatabasePath` 接受显式参数，不再读 `process.env`。其余调用期读取（voice、cli 入口）保持不变，但必须在 bootstrap 之后求值。
3. 判据：扩展 `cloudpit-runtime-flip.test.ts` 的运行时腿（临时 HOME 求值 `main.ts` 后读 `getDatabasePath()`）；静态扫描断言 `server/modules/database/core/index.ts` 不再包含 `process.env.DATABASE_PATH`；变异测试逐臂红（删 bootstrap / 改 named import / 把 `await import('./main.js')` 提到 bootstrap 之前）。
4. 棘轮：`server/index.ts` 移出 oversize/lineBudget 基线，`server/main.ts` 入册；pinned 总行数只降。复跑 `architecture-ratchet`、`server-import-cycle-budget`、`server-composition-startup`、`cloudpit-runtime-flip`。

## AC

- [x] `server/index.ts` 的静态 import 只有 `./load-env.js`，其余模块经 `await import('./main.js')` 求值；`server/main.ts` 存在并导出启动入口；读数：`grep -nE "^import|await import" server/index.ts` 与 `wc -l server/index.ts`（≤20 行）。
- [x] `createDatabaseModule` 接收显式 `databasePath`；`server/modules/database/core/index.ts` 不再包含 `process.env.DATABASE_PATH`（`grep -c` 为 0）；数据库路径的解析只在 `server/load-env.ts` 发生一次。
- [x] 运行时判据：隔离模块图以 `HOME=<tmp>`、未设 `DATABASE_PATH` 求值 `main.ts` 后，`getDatabasePath()` === `<tmp>/.cloudpit/auth.db`；种一个用户后 `needsSetup` 为 false。读数逐字打印实际路径。
- [x] 变异测试：删除 stub 的 bootstrap import、把副作用 import 改回 named import、把 `await import('./main.js')` 提到 bootstrap 之前——三种变异各自红在指定读数（emit 首 import / 运行时路径 / 求值顺序），还原即绿；变异只在内存字符串或临时副本上做，不改仓库文件。
- [x] 静态边界：`server/modules/database/core/index.ts` 的 `process.env.DATABASE_PATH` 计数为 0；`server/load-env.ts` 仍是唯一设置 `process.env.DATABASE_PATH` 的文件；`server/main.ts` 不在模块求值期读 `process.env`（`grep -c` 为 0 或只有注释）。
- [x] 棘轮与回归：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`、`server-composition-startup.test.ts`、`cloudpit-runtime-flip.test.ts` 全绿；`npm run typecheck` exit 0；`npm run lint` exit 0。
- [x] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-server-bootstrap-phase-explicit --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`，`git diff --name-only` 只含本任务 Touches。

## DoD

在隔离 worktree 里真实求值拆分后的入口：临时 HOME 下数据库落在 `<tmp>/.cloudpit/auth.db`，`/api/auth/status` 反映该库；把 bootstrap 移除或改回 named import 后同一读数翻转（红），恢复后转绿。生产服务在 rollout 时重建并重启，`/api/auth/status` 返回 `needsSetup:false` 且 `yale` 用户可登录；重启会关闭当前 resident 会话，由操作者安排（待外部）。

## 验证记录

- 静态边界：`server/index.ts` = 15 行，静态 import 恰为 `["import './load-env.js';"]`；`database/core/index.ts` 的 `process.env.DATABASE_PATH` 计数 0；`server/main.ts` 的 `process.env` 计数 0；生产 `DATABASE_PATH` 赋值者 = `['load-env.ts']`（经 `collectServerSources` 扫描 880 个非测试源文件）。
- emit：正臂首条静态 import = `import './load-env.js';`；删除该 import 与改回 named import 两个内存变异后首条静态 import = `""`（tsc elision 生效），动态 import 仍在产物中。
- 运行时（临时 HOME，未设 `DATABASE_PATH`）：`BOOTSTRAP_DATABASE_PATH=<tmp>/.cloudpit/auth.db`（逐字打印，`<tmp>` 为 `mkdtemp` 的 `cloudpit-main-boot-*`，用后删除）、`NEEDS_SETUP=true`、种一个用户后 `NEEDS_SETUP_AFTER_SEED=false`。组合根求值不调用 `main()`，不监听端口。
- 变异运行时：bootstrap 被 elide / 组合根先于 bootstrap 求值两种变异均 exit 3 并打印 `server bootstrap has not run: the entry must evaluate ./load-env.js before ./main.js`；恢复 bootstrap-first 顺序后 `RESTORED_DATABASE_PATH=<tmp>/.cloudpit/auth.db`，exit 0。
- 回归：`cloudpit-runtime-flip` 16/16；`architecture-ratchet` + `server-import-cycle-budget` + `composition-root-module-registration` + `server-composition-startup` 29/29；`composition-root-wiring` 6/6；`claude-resident-addressable` + `claude-resident-unattended-turn` 2/2；数据库/auth/mcp/cli 抽样 30/30；`npm run typecheck` exit 0；`npm run lint` exit 0（仅既有 warning）。
- 源文本读者随迁：`composition-root-wiring`、`claude-resident-addressable`、`claude-resident-unattended-turn` 三个判据改为读 `server/main.ts`；`composition-root-wiring` 的 module-load 腿改为断言入口在 bootstrap 之后调用导出的 `main()`。
- 组合根读者补迁（fan-in 红后修正）：`mcp-gateway-wiring` 与 `mcp-production-session-wiring` 的 (a) 腿原本拼接 `server/index.ts` 读组合根，入口拆分后该文件只剩 stub、`initializeScheduledMessageDispatcher(chatControl)` 已随组合根移到 `server/main.ts`；两处 root file 列表改为 `main.ts` 后分别 3/3、5/5 绿。`cli-environment-bootstrap` 逐文件复制 `load-env.ts` 的模块图，新增的 `./shared/ports/server-bootstrap.port.js` 未入复制表导致 `MODULE_NOT_FOUND`；补 `shared/ports/server-bootstrap.port.ts` 后 2/2 绿。
- 棘轮：lineBudget pinned total 311609 保持不变（`server/index.ts` 758 → `server/main.ts` 758），`main.ts` 758 < 800 oversize 阈值。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是服务端启动求值顺序与依赖注入重构，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/index.ts
- server/main.ts (new)
- server/load-env.ts
- server/cockpit-liaison-wiring.ts
- server/modules/database/index.ts
- server/modules/database/core/index.ts
- server/modules/database/core/database-path.ts (new)
- server/shared/ports/server-bootstrap.port.ts (new)
- server/shared/tests/cloudpit-runtime-flip.test.ts
- server/shared/tests/composition-root-module-registration.test.ts
- server/shared/tests/composition-root-wiring.test.ts
- server/shared/tests/server-composition-startup.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/modules/providers/tests/claude-resident-addressable.test.ts
- server/modules/providers/tests/claude-resident-unattended-turn.test.ts
- server/modules/cli/tests/cli-environment-bootstrap.test.ts
- server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts
- server/modules/mcp-gateway/tests/mcp-production-session-wiring.test.ts
- tasks/gap-server-bootstrap-phase-explicit.md

## Blocker

**2026-12-13T11:57:01.986Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=8142 server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts passed=false end_ms=1797162728040 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts,server/modules/mcp-gateway/tests/mcp-production-session-wiring.test.ts,server/modules/cli/tests/cli-environment-bootstrap.test.ts,server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts,server/modules/mcp-gateway/tests/mcp-production-session-wiring.test.ts,server/modules/cli/tests/cli-environment-bootstrap.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：3d0e8d64-4c58-4231-afce-d4b141d0cbb0
