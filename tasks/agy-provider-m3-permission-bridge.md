---
id: agy-provider-m3-permission-bridge
title: agy provider M3：ACP 权限请求接审批 UI 与无人值守拒绝
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-provider-m2-resident-acp
goal_ac: AC-484
---
## Proposal
把 ACP 的 `session/request_permission` 接进本项目已有的审批账本与帧。本会话已实测：默认模式下执行 `run_command` 会触发该请求，`options` 为 `allow`（allow_once）与 `deny`（reject_once）；回复 allow 后命令真实执行。本任务实现 allow/deny 映射、无人值守拒绝、以及不留下挂起请求；不新增 provider 分支，复用 Claude 与 Codex 已经在用的审批服务。

## Plan
1. 新建 `agy-acp-permissions.ts`，把 `toolCall` 与 `options` 映射成现有审批请求的 toolName、input、requestId 与选项；回复写回 `{outcome:{outcome:'selected',optionId}}`。
2. host driver 在 turn 中遇到权限请求时，向审批服务登记并等待客户端决定；无浏览器连接且无用户轮时直接选 deny，发 unattended 通知并结束该轮。
3. 把 allow 与 deny 的真实效果接到 `session/update` 的 tool_call 状态；deny 后工具不得执行。
4. 测试 `agy-permission-bridge.test.ts` 覆盖 allow、deny、无人值守、超时与重复请求。
5. 真实 e2e 在隔离实例里跑一次 `run_command`，分别点 Allow 与 Deny，记录工具执行与不执行两条读数。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-bridge.test.ts` exit 0，allow 执行、deny 不执行、无人值守自动拒绝且 turn 结束。
- [x] 真实 ACP `run_command` 的允许与拒绝两条臂各有一份读数，包含 toolCallId 与最终状态。
- [x] 无人值守时不留下 pending 审批；请求被登记为已解决并发出通知。
- [x] `npx playwright test e2e/agy-permission.spec.ts` exit 0，允许与拒绝各一次。
- [x] `npm run typecheck` exit 0。

## DoD
真实浏览器页面里，agy 的 shell 权限请求出现 Allow 与 Deny；允许后命令真实执行并进入 transcript，拒绝后命令不执行且该轮正常结束；关闭浏览器后无人值守请求自动拒绝，不会挂起。只 mock 审批服务不算完成。

## Evidence
- AC1/AC3（fake executable 臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-bridge.test.ts` → `tests 7 / pass 7 / fail 0`（duration_ms 800）。
  - allow：requestId=21e6381b-4473-4f0d-8df4-c6ee2c4ebd55；`tool_result` top-level `isError=false` 且 `content` 含 `FAKE_AGY_PERMISSION`，流文本 `ALLOWED`，`stopReason=end_turn`；resolved `action=allow decidedBy=client`，pending 0。
  - deny：requestId=adf5b480-3aa9-4c69-bd3d-232165bc2e58；`isError=true`、content `Permission denied`，流文本 `DENIED`，`stopReason=end_turn`；resolved `action=deny`。
  - 无人值守（`connectedClientCount=0`）：requestId=fde54ee8-bbfd-4089-9fc7-66da7b50ed64；writer 上无 `permission_request` 帧，`permissions.allPending()=0`、共享账本 `getPendingApprovalsForSession=0`，resolved `decidedBy=unattended action=deny`，notification `code=permission.unattended_refused` ×1，`stopReason=end_turn`。
  - 超时（connected=1、不答、`approvalTimeoutMs=120`）：decidedBy=timeout、action=deny、pending 0、`end_turn`。
  - 重复请求帧（同一 JSON-RPC id 发两次）：`cards=1`、`answers=1`、resolved=1。
  - 无 writer 的 submit 臂：decidedBy=unattended、action=deny、`end_turn`。
- AC2（真实 agy 1.5.25 ACP 臂，2026-12-08，原始协议探针 `/tmp/agy-m3-probe-real/run.mjs`）：
  - allow：pid=3312456，sessionId=669a21b9-27f1-4703-b2fa-cc2e6ea8c165，request rpcId=1，toolCallId=call_12945617285660686736，options=`[allow(allow_once), deny(reject_once)]`；回复 `{"outcome":{"outcome":"selected","optionId":"allow"}}`；最终 toolStatus=completed、exit_code=0、output 含 `AGY_M3_ALLOW_PROBE`；`stopReason=end_turn`（8759ms）。
  - deny：pid=3316279，sessionId=f632cfcf-b28c-4c11-982e-47442e7a6707，toolCallId=call_14071645520978886034；回复 optionId=deny；最终 toolStatus=failed、output 空、agentMessages=[]、`stopReason=end_turn`（5092ms）⇒ 命令未执行且该轮正常结束。
- AC4（真实浏览器、隔离实例，shipped driver + shipped 审批服务 + 确定性 ACP stand-in）：`npx playwright test e2e/agy-permission.spec.ts` → `3 passed (18.5s)`，exit 0（重跑一次 `3 passed (21.2s)`）。
  - allow：toolCallId=call_e2e_e1fb394a，点 `Allow once` 后 toolStatus=completed、executed=true，transcript 出现 `COMMAND_EXECUTED`。
  - deny：toolCallId=call_e2e_e446a84d，点 `Deny` 后 toolStatus=failed、executed=false，transcript 出现 `COMMAND_DENIED`。
  - 关闭浏览器无人值守：toolStatus=failed、executed=false、ACP reply=deny、prompt `stopReason=end_turn`；重开会话路由到 `/session/<id>` 且无权限卡。
- AC5：`npm run typecheck`（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json）exit 0；`architecture-ratchet` 6/6、`server-import-cycle-budget` 20/20 绿（file SCC `sccs=[15,8,3,2]` 不变）；`agy-resident-acp` 5/5、`agy-contract`+`agy-read-facets` 30/30 绿。
- 附带修正（transcript 必需）：`agy-acp-normalize.ts` 的帧改按 **app session id** 寻址（M2 用了 ACP provider id，客户端把它当别的会话丢弃），`tool_result` 改为规范的 top-level `content`/`isError`（M2 的嵌套 `toolResult` 让 `formatToolResultContent(undefined).trim()` 崩掉整个聊天视图）。`agy-resident-acp` 的 (c) 判据同步改为读新形态。

## Touches
- tasks/agy-provider-m3-permission-bridge.md
- server/modules/providers/list/agy/acp/agy-acp-permissions.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/shared/base/approval-requests.service.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- e2e/agy-permission.spec.ts (new)
- e2e/support/agy-fake-acp.mjs (new)
- playwright.config.ts

## ADR-007 暗轴记录
该轴仍暗,理由:本任务新增的是 provider 内部的 ACP 权限桥与 e2e 夹具，复用共享审批服务而非新跨模块依赖；架构层声明与依赖环读数不变（file SCC sccs=[15,8,3,2]），无新的 L_D/L_G 读数。
