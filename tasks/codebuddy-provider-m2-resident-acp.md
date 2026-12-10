---
id: codebuddy-provider-m2-resident-acp
title: codebuddy provider M2：ACP resident host driver（多轮、回放边界、cancel、并发拒绝、无残留）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m1-read-facets
goal_ac: AC-489
---
## Proposal
本任务建 codebuddy 的 resident ACP host driver：一个会话一个 `codebuddy --acp` 进程，NDJSON over stdio，跨多轮存活。选 resident-only 而不是 per-run 的理由已从 proposal §3.3 的旧结论改成两条 measured：per-run 无法让用户在轮中拒绝一次工具（权限只能启动参数预先放开，且不跨 `-r` 继承，§3.3.1），以及 `-p` 的退出码普遍不可依赖（未登录 exit 0、SIGTERM 打断正在跑的轮次也 rc=0 且 stderr 空，只有 SIGKILL 给 -9）。

进程模型按 §7.3 决策 A 取 A1 每进程一会话。A2 单进程多会话排队被否：§2.9 实测两条并发 prompt 只答一条，A 臂 240 s 内没有 result，失败模式是静默丢帧而不是报错，而 guide §4 明确要求 capability without a working resident driver is incomplete。

三条协议约束必须由驱动层承担：session/update 活在 `params.update` 下（旧版说在顶层是错的）；cancel 只有通知形态、没有可回 id 的请求形态；session/fork 回 -32601，所以 IProvider.fork 在 resident 下保持缺失。

## Plan
1. 新建 `server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts`：spawn `codebuddy --acp`，按行读写 NDJSON，带超时与子进程退出监听；进程组启动，close 时按组停止。
2. `codebuddy-acp-normalize.ts` 把 10 类 session/update 归一为项目内统一帧；tool_call 按 toolCallId upsert（同 id 双帧 other → read/edit/execute），不产生两条消息。
3. replay 隔离：session/load 会发 historyReplay:"start"、historyReplayTotalItems、title、若干 user/agent_message_chunk、historyReplay:"end"，这段必须走历史通道，不得当新输出渲染；live 轮开头偶发的 user_message_chunk（带 `_meta["codebuddy.ai"].mode:"history"`）也必须去重，否则用户输入被画两遍。
4. `codebuddy-host-driver.ts`：turn 状态机（idle、prompting、cancelling），cancel 发 notification 而非 request，取消后进程必须仍存活并接受下一轮。
5. 并发守卫：multiplexedHost:false，第二个 prompt 到达时显式报错（busy），绝不排队后静默丢一条。
6. 关闭：close 发 SIGTERM 到进程组，超时后 SIGKILL，并断言无残留 pid。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-acp.test.ts` exit 0。
- [x] 同一 fake 进程内连续两轮 prompt 都拿到 end_turn，且子进程 pid 全程不变（断言只 spawn 了一次）。
- [x] 回放用例：fake 在 session/load 里发 start、two chunks、end，测试断言渲染出的消息条数等于回放前已有的历史条数，没有新增；把边界标志误当普通帧时会红。
- [x] live 轮开头的 user_message_chunk 不产生第二条用户消息：断言该轮用户消息计数为 1。
- [x] cancel 以 notification 发出（测试抓取写给子进程的字节流，断言没有带 id 的 session/cancel 请求），取消后进程 `kill(pid, 0)` 仍成功，且下一轮正常结束。
- [x] 并发保护：第二轮 prompt 在第一轮未结束前发出时得到明确 busy 错误，且第一轮的帧一条不少；断言 fake 没有收到第二个 prompt，而不是断言「没崩」。
- [x] close 后 3 s 内进程组全部退出，`process.kill(-pgid, 0)` 抛 ESRCH。
- [x] `npm run typecheck` exit 0。

## DoD
用 fake codebuddy 就能证明驱动层在回放、取消、并发、关闭四种边界上都不静默失败；用真实 codebuddy（已登录）能跑通连续两轮含工具调用的对话，取消后同一进程继续下一轮，关闭应用后 `ps` 里没有残留 codebuddy 进程。只做到「能起进程、能收一帧」不算达成。

## Evidence
criterion `codebuddy-resident-acp.test.ts` 6/6 通过（fake 臂，真实 spawn 路径 + detached 进程组）：
- (a) two turns pid=同一值 sessionId=同一值 stop=end_turn spawns=1。
- (b) replay captured=2/2 liveUserRows=0：historyReplay 边界与 mode:"history" 都走历史通道，live writer 零新增；live 轮自己的答案仍渲染（非真空绿）。
- (c) echoedUserFrames=1 answer=DEDUPE：live 轮开头的历史 user_message_chunk 不产生第二条用户消息。
- (d) cancel 抓取字节流：cancelId=undefined（无 id 的通知形态），cancel 后 `process.kill(pid,0)` 成功，下一轮 end_turn 且 pid/sessionId 不变。
- (e) 第二轮 prompt 得到 CODEBUDDY_ACP_BUSY，fake 侧含 `CB_SECOND` 的 session/prompt 帧数=0；第一轮 complete 不缺帧。
- (f) closeHost 后 `process.kill(-pid,0)` 抛 ESRCH，会话已解绑。

交叉门（同一 worktree 实跑）：`npm run typecheck` exit 0；codebuddy-read-facets + codebuddy-contract 40/40；server-import-cycle-budget 14/14（两个新子包已按 AC-394 (c) 叶子规则登记，sccs=[] 不变）；architecture-ratchet 6/6（新文件均 ≤800 行）；provider-runtime/capabilities/shell/auth 25/25。

真实臂（本机 codebuddy 2.190.0，已登录，HOME 为真实凭据目录）：同一 pid 3804792 连续两轮 `end_turn`/`SUCCESS`，第二轮真实执行 Bash（tool_use 帧=4、tool_result=1、output `Stdout: REAL_CB_TOOL`，证明权限请求被应答且工具在自己进程内执行）；随后长文轮在流式后 interrupt，`stopReason=cancelled` 且 pid 不变，下一轮仍 `end_turn`；`closeHost` 后 3 s 内进程组 ESRCH、`ps` 无残留 `codebuddy --acp`。

recorded-change 收口（2026-12-10 续跑轮）：`modules/providers/list/codebuddy/{acp,host}` 已按 AC-455 契约同批加入 `cloudpit-goal-exit-gate.baseline.json.moduleDirectories` 与源 pin `GATE_DIRECTORY_PIN`；`cloudpit-goal-exit-gate.test.ts` 3/3 通过（measured=121 frozen=122 pin=122 extra=[] baselineOutsidePin=[]），server-import-cycle-budget 14/14 通过。

## ADR-007 暗轴
该轴仍暗,理由:本任务是新增 resident ACP 驱动，未拆分包边界，L_D/L_G 没有可比的 before/after 读数

## Touches
- tasks/codebuddy-provider-m2-resident-acp.md
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts (new)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts (new)
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/tests/codebuddy-resident-acp.test.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json

## Blocker

**2026-12-10T07:33:16.474Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/cloudpit-goal-exit-gate.test.ts:   AssertionError [ERR_ASSERTION]: a directory outside the frozen baseline is a NEW module directory: modules/providers/list/codebuddy/acp, modules/providers/list/codebuddy/host. This is a recorded-change ratchet: add it to cloudpit-goal-exit-gate.baseline.json.moduleDirectories AND to GATE_DIRECTORY [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：dc9bbcca-18ba-4904-85b7-2b57d8a2d875
