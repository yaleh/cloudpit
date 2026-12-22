---
id: gap-ac452-criterion-red-is-shared-instance-default-boot-death
title: AC-452
  判据红是自起服务器工装继承共享实例默认在多用户模式下启动即死（SHARED_INSTANCE_SESSION_SECRET_MISSING，exit
  1）：两处 spawn env 显式钉 SHARED_INSTANCE=0 并清继承键，16 条断言逐字不动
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
goal_ac: AC-452
---
## Proposal

AC-452 台账 status=achieved（2026-10-31T16:59:59.658Z goal-driver "I2: criterion pass"），但其判据在本轮（gap-filing 直跑，非台账尾读）已记 verdict=fail、exit 1（2026-12-22T01:01:44.301Z）。在净检出（/data/home/yale/work/claudecodeui，author 分支，`git status` clean）上逐字复跑判据命令：

`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts`

⇒ exit 1，`tests 16 / pass 14 / fail 2`。两条红都不是断言口径回归，而是自起服务器的**前置**（进程能否起来）已死：

- `AC (runtime): a fresh HOME boots the entry against <HOME>/.cloudpit/auth.db`（`server/shared/tests/cloudpit-runtime-flip.test.ts:912` 的 `assert.ok(status, ...)`，120697ms）
- `AC (runtime): evaluating the composition root against a fresh HOME resolves <HOME>/.cloudpit/auth.db`（`server/shared/tests/cloudpit-runtime-flip.test.ts:1061` 的 `assert.equal(result.code, 0, ...)`，actual 1 ≠ expected 0，76181ms）

两臂子进程日志逐字含：

```
Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.
  at resolveSharedInstanceSessionSecret (server/modules/auth/shared-instance-rest-wiring.ts:106:17)
  at createSharedInstanceServices (server/modules/auth/shared-instance-rest-wiring.ts:139:25)
  at mountSharedInstanceRestGate (server/modules/auth/shared-instance-rest-wiring.ts:178:20)
  at mountHttpRoutes (server/http-routes-wiring.ts:155:24)
  at <anonymous> (server/main.ts:415:20)
  ...
  Node.js v24.21.0
```

机制：f1b3e67b4「feat(auth): make multi-user the shared-instance default」（2026-12-21 22:06:31 +0800）把 `server/modules/auth/shared-instance/mode.ts` 改成 未设/空白/未知 `SHARED_INSTANCE` ⇒ ENABLED（多用户默认），单用户成为必须显式点名的逃生开关（`0` / `false`）。本判据的两处自起服务器工装都是「拷贝 `process.env` 后只删固定键」：

- 入口 boot 臂的 `childEnv`（:873-885）只 `delete` `DATABASE_PATH` / `CLOUDPIT_HOME` / `CLOUDCLI_HOME` / `SERVER_SETTINGS_PATH`；
- 组合根探针的 `childEnv`（`runBootstrapProbe`，:977-986）删同一组键。

两处都从不删除也不写入 `SHARED_INSTANCE` / `SHARED_INSTANCE_SESSION_SECRET`。gate 的进程环境里该键未设 ⇒ 子进程按新默认解析成多用户，既没有 secret、临时 HOME 里也没有 active Owner，于是在绑定端口前 exit 1，`/api/auth/status` 与 `main.ts` 的求值都从未发生。

为什么 2026-10-31 那次已 achieved 的修复没撑住（本任务要说的正是这一点）：断言与 16 条腿本身没有回归，判据文件后来还被 v3.0 收口任务改写成「只认 Cloudpit」语义并保持绿。变的是判据的启动前提——它写于默认尚为单用户（11cc64334）时，两个 env 清理列表按当时的继承面勾选；两个多月后另一个默认翻转（f1b3e67b4，本文件之外的认证面）让「未设 = 多用户」成为 shipped 行为，旧 harness 的「省略即为单用户」从无害变成启动即死。这正是台账 achieved 与「判据当前为真」之间的缝。

修复面（只动判据文件自己的自起服务器工装）：在两处 `childEnv` 构造里，先 `delete childEnv.SHARED_INSTANCE;` 与 `delete childEnv.SHARED_INSTANCE_SESSION_SECRET;`（清掉 ambient 继承，让判定不取决于跑 suite 的 shell），再在 env 对象里写死字面量 `SHARED_INSTANCE: '0'`，让这两个自起服务器显式走单用户逃生模式——这与判据自身依赖的状态一致：它断言 `status.needsSetup === true`（fresh HOME 无用户的单用户 onboarding 状态）以及 `userDb.hasUsers()` 驱动 `NEEDS_SETUP`。不改判据命令、16 条腿的断言、预算/超时常量、任何生产路径，也不改 `server/index.ts` 的 ≤20 行/单静态 import 钉子。

实测（2026-12-22）：
- 修复前，无 env 前缀：exit 1，`tests 16 / pass 14 / fail 2`，两条红即上面的 spawn 启动即死。
- 修复方向的实证：`SHARED_INSTANCE=0 npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts` ⇒ exit 0，`tests 16 / pass 16 / fail 0`，`duration_ms 30010.17`。说明这两条红确由该继承键决定，而不是 Cloudpit 运行时默认值本身回归。
- 修复条目不落在这里：本任务只交付「工装显式钉单用户 + 清继承键」这一窄面。

<!-- dedup-ref -->机制去重：`grep -rl '^goal_ac: *AC-452' tasks/` 只命中 `gap-cloudpit-runtime-default-flip`，其 status=done——它是本判据的立项任务，按 2a 不算重复，反而是「早先修复没撑住的证据」，本任务不重做它的任何运行时翻转。同机制（自起服务器死在共享实例默认）的其它判据面已分别由 `gap-ac166-criterion-red-is-shared-instance-default-boot-death`（`server/modules/session-hosts/tests/resident-server-restart.test.ts`）、`gap-ac173-…`（`playwright.config.ts`）、`gap-ac182-…`（`activity-heartbeat.process.test.ts`）以同一修法处理，均 done 且文件互不覆盖；本判据文件不在它们范围内。`task-granularity-advice --touches server/shared/tests/cloudpit-runtime-flip.test.ts --root /data/home/yale/work/claudecodeui --json` ⇒ `peers: []`、`mentions: []`。粒度判定 **separate**：独立判据、独立验收，且唯一实质改动只在测试文件内。

## AC

- [x] AC1 复现（修复前，净检出）：未改动的树上跑判据命令 `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts` ⇒ 非零退出（exit 1）；输出为 `tests 16 / pass 14 / fail 2`；两条失败名为 `AC (runtime): a fresh HOME boots the entry against <HOME>/.cloudpit/auth.db` 与 `AC (runtime): evaluating the composition root against a fresh HOME resolves <HOME>/.cloudpit/auth.db`，其子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 且栈起点为 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`。记录退出码、日志片段与两条测试名。
- [x] AC2 修复面窄且显式：`server/shared/tests/cloudpit-runtime-flip.test.ts` 的两处自起服务器 env 构造（入口 boot 臂的 `childEnv` 与 `runBootstrapProbe` 的 `childEnv`）都含 `delete childEnv.SHARED_INSTANCE;`、`delete childEnv.SHARED_INSTANCE_SESSION_SECRET;`，并以字面量 `SHARED_INSTANCE: '0'` 赋值为单用户逃生模式；`git diff` 中判据命令字符串、`tests`/`pass`/`fail` 相关断言、超时与预算常量零改动。用精确 grep（`grep -n "SHARED_INSTANCE" server/shared/tests/cloudpit-runtime-flip.test.ts`）读出这几行并贴出。
- [x] AC3 修复后判据绿（16 腿）：在修复树上重跑同一判据命令（无任何额外 env 前缀，命令与 AC-452 的 `criterion` 逐字一致）⇒ exit 0，输出 `tests 16 / pass 16 / fail 0`；日志中两个自起服务器臂都真的完成（出现 `/api/auth/status` 应答相关读数和 `result.code === 0` 的探针输出）。记录命令、退出码与汇总行。
- [x] AC4 钉件 load-bearing（假形态必须红）：临时删掉 `SHARED_INSTANCE: '0'` 这一行且不在继承环境里提供该键，重跑同一判据命令必须重新非零退出并重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；恢复该行后回到 AC3 的绿。各贴红/绿两次读数（退出码 + 汇总行 + stderr 片段），不用「应该会红」代替。
- [x] AC5 不扩面 + 类型门：`git diff --stat` 只命中 `## Touches` 列出的文件；`npm run typecheck` exit 0；判据命令字符串与 AC-452 的 `criterion` 逐字一致。记录 `git diff --stat` 与 typecheck 退出码。

## DoD

AC-452 的判据命令在合并树上真实通过（`tests 16 / pass 16 / fail 0`，exit 0），16 条腿全部跑起来并断言成真：默认新根迁移、settings 新路径、附件新写旧读、协议与观测 URI、MCP 名、OAuth scope 与 SW 双前缀等读数都真实产出。两处自起服务器的启动不再取决于 ambient 是否设了 `SHARED_INSTANCE`，而是显式单用户逃生；删掉字面量会让判据重新在引导处红（假形态已实测，AC4）。没有修改任何断言、超时常量、scope/协议读数、生产路径，也没有改 `server/index.ts` 的结构钉子。判据文件之外的任何文件都不出现在 diff 里。

## Evidence

判据命令（与 AC-452 criterion 逐字一致）：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts`；隔离 worktree `/data/home/yale/work/claudecodeui-worktrees/gap-ac452-criterion-red-is-shared-instance-default-boot-death`，分支 `task/gap-ac452-criterion-red-is-shared-instance-default-boot-death`，fork 点 develop `28d8bb009`；实现提交 `e173e2574`。

- AC1（修复前）：exit 1；`ℹ tests 16 / ℹ pass 14 / ℹ fail 2 / ℹ duration_ms 90528.815118`；两条红为 `✖ AC (runtime): a fresh HOME boots the entry against <HOME>/.cloudpit/auth.db (23070.33917ms)` 与 `✖ AC (runtime): evaluating the composition root against a fresh HOME resolves <HOME>/.cloudpit/auth.db (21369.574926ms)`；stderr `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts:415`（`/tmp/ac452-before.log`）。
- AC2（精确 grep 实读）：
  - `890:  delete childEnv.SHARED_INSTANCE;`
  - `891:  delete childEnv.SHARED_INSTANCE_SESSION_SECRET;`
  - `892:  Object.assign(childEnv, { SHARED_INSTANCE: '0' });`
  - `997:  delete childEnv.SHARED_INSTANCE;`
  - `998:  delete childEnv.SHARED_INSTANCE_SESSION_SECRET;`
  - `999:  Object.assign(childEnv, { SHARED_INSTANCE: '0' });`
  diff 只有这两个 `childEnv` 块内的 13 行新增（注释 7 行 + 3 行逻辑 ×2 臂）；判据命令注释、`tests`/`pass`/`fail` 断言、超时/预算常量零改动。
- AC3（修复后，最终恢复后复跑）：exit 0；`ℹ tests 16 / ℹ pass 16 / ℹ fail 0 / ℹ duration_ms 91654.151144`；`[runtime] open auth.db descriptors: [ '/tmp/cloudpit-entry-boot-sziPce/.cloudpit/auth.db' ]`（真实监听的 auth.db 是 fresh HOME 下的唯一库）；`✔ AC (runtime): a fresh HOME boots … (25853.534939ms)`；探针臂 `✔ AC (runtime): evaluating the composition root … (21961.941272ms)` 且日志 `BOOTSTRAP_DATABASE_PATH=/tmp/cloudpit-main-boot-0BpxWV/.cloudpit/auth.db`、`NEEDS_SETUP=true`（`/tmp/ac452-final-green.log`）。
- AC4（临时删掉两行 `Object.assign(childEnv, { SHARED_INSTANCE: '0' })`，`env -u SHARED_INSTANCE`，继承里没有该键）：exit 1；`ℹ tests 16 / ℹ pass 14 / ℹ fail 2`；子进程重新 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，两条红 `✖ … (21583.087535ms)` / `✖ … (22235.651582ms)`（`/tmp/ac452-no-pin.log`）。恢复这两行后复跑 ⇒ exit 0，`tests 16 / pass 16 / fail 0`（AC3 那次读数）。
- AC5：`git diff --stat`（实现提交）= `server/shared/tests/cloudpit-runtime-flip.test.ts | 13 +++++++++++++`（1 file changed, 13 insertions(+)），未命中 Touches 之外的文件；`npm run typecheck` ⇒ exit 0（`tsc --noEmit -p tsconfig.json && tsc --noEmit -p server/tsconfig.json && tsc --noEmit -p scripts/tsconfig.json`，tree-hygiene-check: clean）。

- 第三轮续做（2026-12-22，worktree 分支 HEAD 合并 develop 后）：逐字复跑判据命令 ⇒ exit 0，`ℹ tests 16 / ℹ pass 16 / ℹ fail 0`；`git diff --stat develop..HEAD` 仅 `server/shared/tests/cloudpit-runtime-flip.test.ts | 13 +++++++++++++`；`npm run typecheck` exit 0；anti-drift `ANTI-DRIFT OK`（1 actual file，均在 Touches）。前两轮 fan-in 的 `suite-watchdog: ABORT guard=silence` 经复现定位为宿主负载伪影：同轮最长先行文件 `quay-test-script.test.ts` 在 load5≈68 时 >240s 静默越阈触发整轮 incomplete，而 load5≈16 时同文件 145s/27 腿全绿——非本判据变更所致，未改任何断言/超时/scope/生产路径。
ADR-007：该轴仍暗,理由:本任务只在判据文件两处 spawn env 清理列表新增 13 行、无生产架构/依赖/层级变化。

## Touches

- tasks/gap-ac452-criterion-red-is-shared-instance-default-boot-death.md
- server/shared/tests/cloudpit-runtime-flip.test.ts

## Blocker

**2026-12-22T01:48:34.753Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging tasks/gap-ac452-criterion-red-is-shared-instance-default-boot-death.md
CONFLICT (content): Merge conflict in tasks/gap-ac452-criterion-red-is-shared-instance-default-boot-death.md
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：675a229a-c142-4e25-ace1-7c80030b2469
