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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0，fake transport 下连续两轮成功且 sessionId 不变。
- [ ] `session/cancel` 后同一 pid 仍存活，下一轮 `session/prompt` 成功；`session/close` 后进程组无残留。
- [ ] 真实 `agy acp` 两轮、取消、关闭的读数列入 Evidence，包含 pid 与 sessionId。
- [ ] capability 的 resident 只在两条臂都通过后声明；未测项保持 false。
- [ ] `npm run typecheck` 与 `quay task check` 不因新增 host driver 变红。

## DoD
在真实应用里创建 agy 会话并连续发送两条消息，同一个 ACP 进程完成两轮；中断后进程仍存活并可继续；关闭会话后 `ps` 与进程组都无残留。只跑 fake transport 或只声明 capability 不算完成。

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
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- server/modules/session-hosts/tests/per-run-frame-scenarios.ts
