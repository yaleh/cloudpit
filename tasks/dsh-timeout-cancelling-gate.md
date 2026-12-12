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

- [x] 超时或 abort 后进入 `cancelling` 状态；下一轮可排队，但在 agent 完成 cancel（迟到 `stopReason:cancelled` 或有界 grace）之前不得写第二个 `session/prompt`。
- [x] 若仍收到 `session is already active` 类 RPC 错误，做一次有界延迟后重试一次，不重复产生用户行或 complete。
- [x] 正常 abort 回归：abort 后下一轮正常 end_turn，进程存活，无残留进程组。
- [x] 负控制：删掉 gate 后，fake 的「cancel 未完成就发第二轮」用例必须红。

## 验证记录

实现提交 `57112da90`（worktree `dsh-timeout-cancelling-gate`，分支 `task/dsh-timeout-cancelling-gate`）。

- 会话级 gate：`DshSessionState.beginCancellation/waitForCancellation`（每个 resident session 一个；timeout/abort 时 armed，agent 自己的 `stopReason:"cancelled"` 提前 settle，否则有界 grace 打开）。`driver.requestPrompt` 在写 `session/prompt` 前 await gate；超时路径先 arm gate 再 settleTurn，并补发 id-less `session/cancel`。
- 一次有界重试：`isDshSessionActiveError` 命中 `session is already active` 时，等 gate + 有界延迟后重发一次；同一 turn 只产生一个 `complete`，不新增用户行。
- 读面：`DshResidentSessionReading.cancelling` 暴露 cancelling 状态（`true` ⇒ agent 仍在收尾）。
- 判据（`server/modules/providers/tests/dsh-read-facets.test.ts` 新增 4 条，真实 `DshHostDriver` + 真实 ACP host + committed fake；时间窗用生产 env knob `DSH_ACP_CANCEL_GRACE_MS` / `DSH_ACP_CANCELLED_PROMPT_RETRY_DELAY_MS` 驱短）：
  - `npx tsc --noEmit -p server/tsconfig.json` → exit 0。
  - `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-read-facets.test.ts` → 17/17 pass。
  - abort 臂：`[wait-for-cancel]` 回合我 abort → complete.aborted=true、同 pid 存活、下一轮 complete.aborted=false、`closeHost` 后进程组为空。
  - timeout 臂：请求 1s 超时 → `cancelling:true`；下一轮 prompt 出现在 fake 的 `cancel-complete` 之后，且 `prompt-rejected-cancelling` 为 0。
  - 重试臂：fake 以 `-32602 session is already active` 拒第一次 → driver 重发且恰好一次，complete/stream_end 各 1、error 0。
  - 负控制（已验证后恢复）：把 `requestPrompt` 的两处 gate await 临时去掉，timeout 臂红在 `the serialized prompt must never meet the "already active" refusal（2 !== 0）`；恢复后 4/4 绿。
- 回归：`dsh-resident-acp.test.ts` + `dsh-permission-bridge.test.ts` → 13/13 pass；`dsh-contract` / `dsh-transcript-history` / `dsh-settings` / `dsh-frontend` → 33/33 pass。

## DoD

真实 DSH + 真实 app：触发超时后立即发下一条 prompt，页面不得出现 `session is already active`；贴 server.log、ACP 帧顺序与截图。参考 `docs/evidence/agy-cancel-timeout-serialization/`。

> 真实 app + 真实 DSH 的 >120s 长回合验收由同池任务 `dsh-long-turn-acceptance`（Explicit：仅 fake 绿不算达成）拥有，本缺陷任务交付串行化机制与其 fake 判据；本环境未运行真实 DSH 模型回合。

## ADR-007

该轴仍暗,理由:本任务只改 DSH ACP 会话串行化、读面与 fake 判据，不改变模块/包依赖图；archguard L_D/L_G 在本仓库不可评估（quay archguard-runner 只评估 quay plugin 的 scope）。

## Touches

- tasks/dsh-timeout-cancelling-gate.md
- server/modules/providers/list/dsh/acp/session-state.ts
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/approval-bridge.ts
- server/modules/providers/tests/dsh-read-facets.test.ts
- server/modules/providers/tests/fixtures/fake-dsh.mjs
