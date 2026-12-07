---
id: agy-provider-m2-resident-acp
title: agy provider M2：ACP resident host driver（多轮、中断、关闭、进程组）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-provider-m1-read-facets
goal_ac: AC-483
---
## Proposal
实现 agy 的首版生命周期 resident 路径：一 app session 一 `agy acp` 进程，newline-delimited JSON-RPC，跨轮持有同一 conversation。本会话已实测 `session/new`、`session/prompt`、`session/update`、`session/list`、`session/load`、`session/set_model`、`session/set_mode` 与 `session/close` 的形状；`session/cancel` 的进程存活与下一轮能力仍是未测项，本任务必须用 fake transport 与真实 `agy acp` 两条臂补上，未测前 capability 不得声明 resident。

## Plan
1. 新建 ACP 子包：进程组 spawn/停止、行协议 connection、client 动词、`session/update` 归一化。
2. 新建 host driver：持 sessionId 映射、跨轮状态、turn 结束以 `session/prompt` 的 `stopReason` 为准；`session/cancel` 中断，`session/close` 关闭。
3. 挂到 agy provider 的 `hostDriver`，capability 的 `lifecycleModes` 仅在 fake 与真实两臂通过后加入 resident。
4. 进程组停止：关 stdin、SIGTERM、超时 SIGKILL，并等待整个组退出；测试结束后无残留。
5. 归一化 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`usage_update`、`session_info_update` 到现有 NormalizedMessage 词汇，不新增 provider 分支。
6. 测试 `agy-resident-acp.test.ts` 覆盖两轮、同 sessionId、cancel 后存活、close 无残留与异常帧。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0，fake transport 下连续两轮成功且 sessionId 不变。
- [x] `session/cancel` 后同一 pid 仍存活，下一轮 `session/prompt` 成功；`session/close` 后进程组无残留。
- [x] 真实 `agy acp` 两轮、取消、关闭的读数列入 Evidence，包含 pid 与 sessionId。
- [x] capability 的 resident 只在两条臂都通过后声明；未测项保持 false。
- [x] `npm run typecheck` 与 `quay task check` 不因新增 host driver 变红。

## DoD
在真实应用里创建 agy 会话并连续发送两条消息，同一个 ACP 进程完成两轮；中断后进程仍存活并可继续；关闭会话后 `ps` 与进程组都无残留。只跑 fake transport 或只声明 capability 不算完成。

## Evidence
- AC1/AC2（fake executable 臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` → 5/5 pass。
  - 两轮：pid=2293578，sessionId=99ac13b3-3782-4554-ac11-1981ebb5dd49，两轮 `stopReason=end_turn`，pid/sessionId 均不变（测试读出）。
  - cancel/close：pid=2293649，sessionId=b4906544-675a-4863-9c17-810d2311fef7；cancel 后 `stopReason=cancelled` 且 pid 存活，下一轮 `end_turn` 同 pid/sessionId；close 后 `process.kill(-pid,0)` 报 ESRCH（`groupAfterClose=empty`）。
  - 归一化：`tool_call`→`tool_use`、`tool_call_update`→`tool_result`（M2 对 permission 请求回 deny）、`usage_update`/`session_info_update`→`status`；异常行只报一次 `invalid JSON`，其后合法回复仍 resolve。
- AC3（真实 agy 1.5.25 臂，2026-12-08）：
  - 走 shipping 路径 `providerRuntimeService.run → AgyHostDriver → agy acp`（隔离 DATABASE_PATH，session 行 lifecycle_mode=resident）：pid=2426205，acpSessionId=3db43e29-f34f-45b0-9ff3-bb777e21b37c。TURN1/TURN2 均 `end_turn` 且同 pid，正文分别为 `AGY_REAL_ARM_ONE`、`AGY_REAL_ARM_TWO`；abort 返回 true，cancel 轮 `stopReason=cancelled`、`aborted=true`、pid 仍存活；cancel 后 `AGY_REAL_ARM_AFTER_CANCEL` 同 pid 成功；`closeHost` 后 454ms 进程组为空。
  - 原始 ACP 探针复核：pid=1935340，sessionId=c74a9e24-d3d9-42ed-8304-9c6453662aec；两轮 `end_turn`，cancel 1929ms 返回 `cancelled` 且 pid 存活，下一轮 `end_turn` 同 pid/sessionId，`session/close` 后 851ms 组空。另有 pid=1756217，sessionId=bae238bb-572e-470a-a358-616a14828632 的两轮+close 读数为同样形状。
  - 据此 `session/cancel` 是对端无 JSON-RPC 响应的 notification，turn 的终止信号是 in-flight `session/prompt` 的 `stopReason=cancelled`；driver 以 2s grace 兜底把 cancel 视为终止，但仍等待真实 reply 正常 settle。
- AC4：capability 行 `lifecycleModes=['per-run','resident']`、`defaultLifecycleMode='per-run'`；`residentFeatures` 仅 `interruptKeepsProcess=true`、`liveReconfigure=['model','permissionMode']`（M0 已实测 `session/set_model`/`session/set_mode`），其余 7 项 false。
- AC5：`npm run typecheck` 三个 tsconfig 均 exit 0；本任务新文件均在 800 行以内，`architecture-ratchet`、`server-import-cycle-budget`、`cloudpit-goal-exit-gate` 单跑全绿（新增 `agy/acp`、`agy/host` 两目录按 AC-394 (c) 通道登记，`sccs=[]` 不变，nodeCount 112→114）。

## Touches
- tasks/agy-provider-m2-resident-acp.md
- server/modules/providers/list/agy/acp/agy-acp-process.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-connection.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-client.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts (new)
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts (new)
- server/modules/providers/list/agy/host/agy-resident-state.ts (new)
- server/modules/providers/list/agy/host/agy-resident-launch.ts (new)
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/agy-resident-acp.test.ts (new)
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- server/modules/session-hosts/tests/per-run-frame-scenarios.ts
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- src/shared/constants.ts

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只新增 provider 内部的 acp/host 子包并按 AC-394 (c) 登记，未改动架构层声明或依赖环读数（既有 sccs=[15,8,3,2] 不变），无可测的 L_D/L_G 变化。
