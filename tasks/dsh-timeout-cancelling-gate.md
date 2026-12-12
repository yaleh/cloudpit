---
id: dsh-timeout-cancelling-gate
title: DSH 超时/取消后串行化下一轮，避免 "session is already active"
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

DSH 一超时，`session-state.ts:199-205` 的 `settleTurn` 就清空 `activeTurn`，但 ACP 会话仍在运行。此时再发 prompt 会撞上 M0 实测的 `-32602 session is already active`（`docs/proposals/dsh-provider-integration.md:81`）。agy 已用 `tasks/agy-cancel-timeout-serialization.md`（done）的 cancelling gate + 一次有界重试解决；DSH 没有对应机制。

## AC

- [ ] 超时或 abort 后进入 `cancelling` 状态；下一轮可排队，但在 agent 完成 cancel（迟到 `stopReason:cancelled` 或有界 grace）之前不得写第二个 `session/prompt`。
- [ ] 若仍收到 `session is already active` 类 RPC 错误，做一次有界延迟后重试一次，不重复产生用户行或 complete。
- [ ] 正常 abort 回归：abort 后下一轮正常 end_turn，进程存活，无残留进程组。
- [ ] 负控制：删掉 gate 后，fake 的「cancel 未完成就发第二轮」用例必须红。

## DoD

真实 DSH + 真实 app：触发超时后立即发下一条 prompt，页面不得出现 `session is already active`；贴 server.log、ACP 帧顺序与截图。参考 `docs/evidence/agy-cancel-timeout-serialization/`。

## Touches

- tasks/dsh-timeout-cancelling-gate.md
- server/modules/providers/list/dsh/acp/session-state.ts
- server/modules/providers/list/dsh/acp/approval-bridge.ts
- server/modules/providers/tests/dsh-read-facets.test.ts
