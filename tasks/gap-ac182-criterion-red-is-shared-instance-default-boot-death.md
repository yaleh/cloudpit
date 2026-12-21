---
id: gap-ac182-criterion-red-is-shared-instance-default-boot-death
title: AC-182
  判据红是进程测试自起服务器继承共享实例默认在多用户模式下启动即死（SHARED_INSTANCE_SESSION_SECRET_MISSING，exit
  1）：bootServer 显式钉 SHARED_INSTANCE=0 并清掉继承键，判据命令与心跳断言逐字不动
status: ready
labels:
  - gap
  - defect
  - test-harness
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-182
---
## Proposal

AC-182 台账 evidence at 2026-12-21T15:28:42.256Z 记 verdict=fail、exit 1，栈落在 `server/modules/websocket/tests/activity-heartbeat.process.test.ts:239`（第一条用例的 `bootServer` 等 `/health` 超时）与 `:522`（第二条用例同处）。本轮直接复跑同一判据命令：子进程在

`resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`

抛出 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`（`code: 'SHARED_INSTANCE_SESSION_SECRET_MISSING'`，Node.js v24.21.0）后 exit 1，`/health` 端口从未监听。两条用例用的是同一个 `bootServer`，所以整条判据死在引导阶段，一条心跳断言都没跑。

机制：f1b3e67b4「feat(auth): make multi-user the shared-instance default」把 `server/modules/auth/shared-instance/mode.ts` 改成 未设/空白/未知 `SHARED_INSTANCE` ⇒ ENABLED（multi-user 默认），单用户是必须显式点名的逃生开关（`0`/`false`）。而本测试的 `bootServer`（`activity-heartbeat.process.test.ts:166-226`）拷贝 `process.env` 后只删除 `DATABASE_PATH/HOST/SERVER_PORT/JWT_SECRET/ANTHROPIC_*/ACTIVITY_*` 这一固定列表，从不删除也不设置 `SHARED_INSTANCE`；gate 的进程环境里该键未设 ⇒ 子进程按新默认解析成 multi-user，既没有 secret 也没有（临时库里）active Owner，于是在绑定端口前退出。这个测试写于默认翻转之前，因此这不是心跳断言回归，而是新默认引入的引导死。

<!-- dedup-ref -->
相关但不同面：`gap-ac173-criterion-red-is-shared-instance-default-boot-death`（done）修的是 e2e `playwright.config.ts` 的共享 `webServer`，本任务修的是本测试文件自己的 spawn 辅助 `bootServer`，两者文件不同、互不覆盖；同族的自起进程测试 `server/modules/session-hosts/tests/resident-server-restart.test.ts` 与 `server/modules/mcp-gateway/tests/oauth-flow.e2e.test.ts` 也缺同样的键，它们各自属于别的 AC，本任务只改 AC-182 的这一份、不扩面。

修法：在 `bootServer` 的环境清理列表里加入 `SHARED_INSTANCE` 与 `SHARED_INSTANCE_SESSION_SECRET`（清掉 ambient 继承），再在 `Object.assign(env, {...})` 里写死字面量 `SHARED_INSTANCE: '0'`，让这个自起服务器显式走单用户逃生模式——这也与测试本身依赖的 legacy JWT 路径（`scripts/mint-token.mjs`、`authenticateToken`）一致。判据命令、心跳断言、阈值常量与第二条 defaults 用例一个字不改。

本树 A/B（2026-12-21，同一净检出）：`SHARED_INSTANCE=0 npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/activity-heartbeat.process.test.ts` ⇒ exit 0，`pass 2 fail 0`，日志 `activity.hello bootId=…`、`activity.beats count=5 bootIds=["…"]`、`activity.restart first=… second=…`（不同）、`activity.defaults intervalMs=5000 unreachableAfterMs=15000`；不带该环境键（即当前 gate 命令）⇒ exit 1、端口未监听、stderr 带上述 code。

## AC

- [x] AC1 复现（修复前）：在未改动的树上跑 `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/activity-heartbeat.process.test.ts`，进程非零退出；子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，且栈的起点是 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。记录退出码与 stderr 路径。
- [x] AC2 修复面窄且显式：`activity-heartbeat.process.test.ts` 的 `bootServer` 删除列表含 `SHARED_INSTANCE` 与 `SHARED_INSTANCE_SESSION_SECRET`，且 `Object.assign(env, {...})` 里以字面量 `SHARED_INSTANCE: '0'` 赋值为单用户逃生模式；文件内不存在从 `process.env` 透传 `SHARED_INSTANCE` 的赋值。用精确命令读出这两处（如 `grep -n "SHARED_INSTANCE" server/modules/websocket/tests/activity-heartbeat.process.test.ts`）。
- [x] AC3 修复后判据绿：合并树/分支上重跑同一判据命令（无任何额外 env 前缀）⇒ exit 0，输出 `pass 2` 与 `fail 0`；日志同时出现 `activity.hello`、`activity.beats`（bootId 集合大小为 1）、`activity.restart`（first 与 second 不同）与 `activity.defaults intervalMs=5000 unreachableAfterMs=15000`。记录命令、退出码与关键日志行。
- [x] AC4 钉子 load-bearing（假形态必须红）：临时移除 `SHARED_INSTANCE: '0'` 这一行并且不在继承环境里提供该键，重跑同一判据命令必须重新非零退出、stderr 重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；恢复该行后回到 AC3 的绿。记录移除版的退出码与 stderr 片段，证明这行不是装饰。
- [x] AC5 不扩面 + 类型门：`git diff --stat` 只命中 Touches 列出的文件；`npm run typecheck` exit 0；判据命令字符串与 AC-182 的 expect 逐字一致（不带 `SHARED_INSTANCE=` 前缀或别的包装）。记录 `git diff --stat` 与 typecheck 退出码。

## DoD

AC-182 的判据命令在合并树上通过（`pass 2`、`fail 0`），两条用例（周期心跳 + 出货默认值宣告）都真的跑起来并断言成真；自起服务器的启动不再取决于 ambient 是否设了 `SHARED_INSTANCE`，而是显式单用户逃生；删掉 `bootServer` 里的 `SHARED_INSTANCE: '0'` 会让判据重新在引导处红（假形态已实测）；没有修改任何心跳断言、`BEAT_MS`/`BUDGET_MS`/阈值常量、`guard` 或第二条 defaults 用例。

## Touches

- tasks/gap-ac182-criterion-red-is-shared-instance-default-boot-death.md
- server/modules/websocket/tests/activity-heartbeat.process.test.ts

## Evidence

（立案前实测）
- 台账读数：AC-182 evidence at 2026-12-21T15:28:42.256Z，verdict=fail，命令 `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/activity-heartbeat.process.test.ts`，栈落 `:239` 与 `:522`。
- 复现（2026-12-21 本树）：同一命令 exit 1；子进程 stderr 逐字含 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`，端口未监听。
- A/B：带 `SHARED_INSTANCE=0` 跑同一命令 ⇒ exit 0，`tests 2 / pass 2 / fail 0`，`activity.hello bootId=…`、`activity.beats count=5 bootIds=["…"]`、`activity.restart first=… second=…`、`activity.defaults intervalMs=5000 unreachableAfterMs=15000`。
- 代码：`server/modules/auth/shared-instance/mode.ts` 的 `resolveSharedInstanceMode` 未设/空白/未知 ⇒ `{enabled:true, source:'default'}`；`activity-heartbeat.process.test.ts` 的 `bootServer` 环境清理列表不含 `SHARED_INSTANCE`。
- 粒度：`task-granularity-advice --touches server/modules/websocket/tests/activity-heartbeat.process.test.ts` ⇒ `peers: []`、`mentions: []`（无合并候选）。

（本次执行读数；worktree 分支 `task/gap-ac182-criterion-red-is-shared-instance-default-boot-death`；判据命令均无额外 env 前缀）
- AC1（修复前复现）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/activity-heartbeat.process.test.ts` ⇒ exit 1。日志 `/tmp/ac182-ac1-before.log`：`Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: ...`，`code: 'SHARED_INSTANCE_SESSION_SECRET_MISSING'`；栈逐行 `resolveSharedInstanceSessionSecret (server/modules/auth/shared-instance-rest-wiring.ts:106) ← createSharedInstanceServices (:139) ← mountSharedInstanceRestGate (:178) ← mountHttpRoutes (server/http-routes-wiring.ts:155) ← server/main.ts:415`；两条用例同死在 `bootServer` 的 `/health` 超时（`:239`）与第二条（`:522`）。
- AC2（修复面）：`grep -n "SHARED_INSTANCE" <file>` ⇒ `177:    'SHARED_INSTANCE',`、`178:    'SHARED_INSTANCE_SESSION_SECRET',`（删除列表）、`197:    SHARED_INSTANCE: '0',`（`Object.assign` 字面量）；`grep "SHARED_INSTANCE.*process\.env"` 零命中，透传不存在。
- AC3（修复后判据）：同一命令 ⇒ exit 0，`ℹ tests 2 / ℹ pass 2 / ℹ fail 0`。日志 `/tmp/ac182-ac3-after.log`：`activity.hello bootId=06e35f54-… heartbeatIntervalMs=200 unreachableAfterMs=600`、`activity.beats count=5 bootIds=["06e35f54-…"]`（集合大小 1）、`activity.restart first=06e35f54-… second=6930c9ed-…`（不同）、`activity.defaults intervalMs=5000 unreachableAfterMs=15000`。
- AC4（钉子 load-bearing）：临时删掉 `SHARED_INSTANCE: '0',` 这一行（保留删除列表，ambient 无该键）后重跑同一命令 ⇒ exit 1，日志 `/tmp/ac182-ac4-removed.log` 重新出现 4 处 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；`git checkout --` 恢复该行后重跑 `/tmp/ac182-ac4-restored-green.log` ⇒ exit 0、`pass 2`、`fail 0`。
- AC5（不扩面 + 类型门）：`git diff --stat develop` ⇒ 仅 `server/modules/websocket/tests/activity-heartbeat.process.test.ts | 6 ++++++`，`1 file changed`；`npm run typecheck` ⇒ exit 0（pretypecheck `tree-hygiene-check: clean`）。判据命令与 `goals/AC-182-….md` 的 `criterion` 逐字一致（`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/activity-heartbeat.process.test.ts`），执行时无 `SHARED_INSTANCE=` 前缀或其它包装。
- 该轴仍暗,理由:仅改测试自起服务器的环境键（scrub 继承 + 显式 SHARED_INSTANCE=0），不新增/搬动生产依赖与模块边界，无自己的 L_D/L_G 读数可用。
