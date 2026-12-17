---
id: gap-ac483-available-commands-session-new-chunk-race
title: AC-483 判据红是 available_commands_update 与 session/new 同 chunk 竞态：router 在
  adopt sessionId 前丢弃控制帧（10 轮复现 1 红，单 chunk 臂可确定性复现）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-483
---
## Proposal

来源：本轮 gap-filing 的**直接测量**，不是台账尾巴。GOAL-058 的 AC-483（`goals/AC-483-agy-resident-acp-多轮宿主可用.md`）判据是整文件 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts`；driver 在 `2026-12-17T11:23:00.923Z` 直跑得 `verdict: fail`，失败逐字为 `timed out waiting for the driver to store the advertised commands at waitFor (…agy-resident-acp.test.ts:139:13)`，调用点 `(:745:5)` = 用例 (g)。

**本轮复现（2026-12-17T11:24Z，当前 develop HEAD `0f60bf3a0`）**：同一命令连跑 10 次，**9 绿 1 红**；第 9 次红在完全相同的位置——用例 (g) 耗时 `10047ms` 后抛 `Error: timed out waiting for the driver to store the advertised commands`，其余 10 条用例同轮全绿。另一次单独直跑为 `tests 11 / pass 11 / fail 0`。⇒ 判据不是稳定假，而是**间歇红**；因为 AC-483 的 criterion 是整文件、任何一条红即 exit 1，这个竞态足以把台账翻红（driver 本轮的 fail 就是它）。

**机制（代码级定位，非猜测）**：

- `AgyHostUpdateRouter.clientFor` 的 `client.onUpdate` 回调先按 ACP sessionId 查驻留会话：`server/modules/providers/list/agy/host/turn/agy-host-update-router.ts:96` → `findAgyResidentSession(sessions.values(), sessionId)`；查不到就 `return`（`:97-98`），该帧被丢弃。
- `findAgyResidentSession` 只按 `session.sessionId === providerSessionId` 匹配（`server/modules/providers/list/agy/host/resident/agy-resident-state.ts:238`）。
- 而 `session.sessionId` 只在 `await client.newSession({cwd})` 的**续体**里由 `adoptAgySessionResult` 写入（`server/modules/providers/list/agy/host/turn/agy-host-model-mode.ts:120-121`）。
- fake ACP 的 `session/new` 分两次写 stdout：先 `respond(...)`（`fixtures/fake-agy.mjs:534` → `writeLine` `:187`），紧接着 `emitUpdateFor(... available_commands_update ...)`（`:1030`）。当这两行被父进程**读进同一个 chunk** 时，readline 先在同一个同步栈里派发通知帧，请求 promise 的续体要到微任务才跑 —— 于是 router 在 adopt 之前看到该帧，`findAgyResidentSession` 返回 null，命令被丢弃；若两行落在不同 chunk，续体先跑、帧被接住，用例就绿。这解释了负载下 ~1/10 的红。
- `multiplexedHost: false`（一个 ACP 进程只承载一个会话），所以「该 host 上尚未 adopt 的唯一会话」在语义上是无歧义的；修复不需要依赖 chunk 时序。

**为什么早先的修复没有兜住**：`gap-agy-slash-commands-available-commands-not-surfaced`（status done）当年只修了「无回合进行时 `active?.writer` 提前 return 吃掉该帧」这一半——它把命令读取移到 active-turn guard 之前（现 `agy-host-update-router.ts:100-104`），但**仍然先按 `sessionId` 查会话**，默认会话已经 adopt。`agy-provider-m2-resident-acp`（status done，`goal_ac: AC-483`）的 Evidence 只记录了当时的 5/5 绿，没有钉住「帧与 session/new 同 chunk 到达」的时序；随后的 `refactor(providers/agy): split host into resident/turn/catalog leaves`（`9cfa1a58d`）把这段逻辑搬进 update router 时原样保留了该假设。⇒ 这是修复面不完整 + 用例非确定性，不是旧修复被回滚。

<!-- dedup-ref --> **去重读数**（立案时实测）：`grep -rn "^goal_ac: *AC-483" tasks/*.md` 仅命中 2 条，`agy-provider-m2-resident-acp` 与 `gap-ac483-criterion-ledger-red-is-merge-race`，`status` 逐字都是 `done`；在飞扫描（todo/ready/needs-human 且 `goal_ac: AC-483`）**0 命中** ⇒ 无在飞认领者。按 file-task 的 2a：`done` 只代表「已合并」，对现在仍为假的判据它是「旧修复没兜住」的证据，故新立案而非重复。`gap-ac483-criterion-ledger-red-is-merge-race` 是 verification-only 归因（当时直跑 5/5、判红为 merge race），与本条的机制不同：本条测到的是**当前代码的间歇竞态**，不是落地时序。

**粒度**：`task-granularity-advice.js --touches <本任务 Touches> --json` → `peers: []`、`mentions: []` ⇒ 无合并候选，独立立案（same mechanism 的另一条在飞任务不存在）。

## Plan

1. **先把红变成确定性的**：在 `server/modules/providers/tests/fixtures/fake-agy.mjs` 增加一个可开关的写路径（例如 `FAKE_AGY_COALESCE_SESSION_NEW_COMMANDS=1`），把 `session/new` 的 reply 行与 `available_commands_update` 行拼成**一次** `process.stdout.write`（单 chunk）。用例 (g) 显式用该开关；在未修复的代码上它必须**稳定红**（贴出红读数），这就是本 task 的 red-first 臂。
2. **修 router 的 adopt 前丢帧**：在 `AgyHostUpdateRouter.clientFor` 的 `onUpdate` 里，`findAgyResidentSession` 未命中时，回退到**该 host 上唯一的、`sessionId === null` 的驻留会话**（`multiplexedHost: false` ⇒ 一个进程一个会话；要求候选恰好 1 个，避免把别的 host/已 adopt 会话误配）。只允许 `available_commands_update`（以及同样在 adopt 前到达的 control 帧，如 `current_mode_update`/`config_option_update`）走这条回退；transcript 帧仍必须受 active-turn guard 约束，不得凭空写进 writer。
   - 可接受的等价实现：router 暂存「未匹配的 control 帧」按 host/ACP sessionId 缓存，并在 `ensureAgyProviderSession` adopt 成功时 flush；但**不得**用「延迟一个微任务/等下一个 chunk」来绕过，那只是把竞态换了个赌注。
   - 若回退需要 driver 注入 host 上会话列表，可改 `agy-host-driver.provider.ts` 的 `AgyUpdateRouterDeps`，但保持 router 不直接 import 进程/DB。
3. **保留既有语义**：命令帧仍不得变成 transcript 行（沿用现有 `stream_delta` 计数断言）；已 adopt 的会话仍走原 `findAgyResidentSession` 快路径。
4. **负控**：回退短路（或删掉该分支）后，第 1 步的单 chunk 臂必须红；恢复后绿。把变异 diff/命令写进 Evidence。
5. **稳定性读数**：修好后 AC-483 判据**连续 20 次** exit 0；再在有并行负载时跑一次（例如同时跑另一个 server 测试文件或在 fan-in suite 中跑），记录读数。
6. **回归**：`agy-contract.test.ts`、`npm run typecheck`、`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`。若本改动让 LOC 棘轮超线，按 RECORDED CHANGE 同提交更新 `server/shared/tests/architecture-ratchet.baseline.json`（只上调实际超出的项，不顺手放宽别的）。

## AC

- [ ] 单 chunk 红先行臂：`FAKE_AGY_COALESCE_SESSION_NEW_COMMANDS=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` 在**修复前**稳定红（用例 (g) 的 `waitFor` 超时，点名 `available_commands_update`/advertised commands），贴出红读数；修复后同一命令 exit 0 且读回 `goal,swarm,quay:execute`。
- [ ] AC-483 判据稳定性：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` **连续 20 次** exit 0（逐次贴 `pass 11 / fail 0`；允许在 Evidence 里以循环日志摘录，但 20 次必须齐全），且在有并行负载时至少 1 次 exit 0。
- [ ] 负控：短路/删除 adopt 前回退分支后，单 chunk 臂红；恢复后全绿，并贴出变异 diff 与两次读数。
- [ ] 语义不回归：命令帧不进入 `stream_delta`（用例 (g) 既有断言仍绿）；已 adopt 会话仍按 sessionId 精确匹配（可加一条断言：两个 host 各一会话时，未匹配帧不会被写到另一个 host 的会话）。
- [ ] 回归读数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-contract.test.ts` exit 0；`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；跑完 `pgrep -af 'fake-agy|agy acp'` 无输出。

## DoD

判据在**确定性同 chunk 臂 + 20 次连续直跑**下都绿：不是「某一次碰巧绿」，而是把「`session/new` reply 与 `available_commands_update` 同 chunk 到达」这个真实可达时序钉成常驻用例后仍绿。用真实机制落地：fake ACP transport 的两个 child 进程（两轮臂与 (g) 臂）都真实 spawn、真实收帧、真实 adopt，命令从 driver 的驻留会话读回；只把 `waitFor` 的超时从 10s 调大或改成 `sleep` 不算修复。改动只落在入口/host 路由与测试夹具，transcript 归一化与状态机语义不变。合并前把判据 20/20、单 chunk 臂、负控与回归读数全部写进 Evidence；若 driver 下一轮把 AC-483 台账翻 pass，把该 gate-event/round 行也贴进来（未发生则如实注明，不代替 driver 写 goal store）。

## Touches

- tasks/gap-ac483-available-commands-session-new-chunk-race.md (self)
- server/modules/providers/list/agy/host/turn/agy-host-update-router.ts
- server/modules/providers/list/agy/host/resident/agy-resident-state.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts (only if the router dependency needs the host session set)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/shared/tests/architecture-ratchet.baseline.json (only if the LOC ratchet actually exceeds a pin; RECORDED CHANGE in the same commit)
