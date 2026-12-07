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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-bridge.test.ts` exit 0，allow 执行、deny 不执行、无人值守自动拒绝且 turn 结束。
- [ ] 真实 ACP `run_command` 的允许与拒绝两条臂各有一份读数，包含 toolCallId 与最终状态。
- [ ] 无人值守时不留下 pending 审批；请求被登记为已解决并发出通知。
- [ ] `npx playwright test e2e/agy-permission.spec.ts` exit 0，允许与拒绝各一次。
- [ ] `npm run typecheck` exit 0。

## DoD
真实浏览器页面里，agy 的 shell 权限请求出现 Allow 与 Deny；允许后命令真实执行并进入 transcript，拒绝后命令不执行且该轮正常结束；关闭浏览器后无人值守请求自动拒绝，不会挂起。只 mock 审批服务不算完成。

## Touches
- tasks/agy-provider-m3-permission-bridge.md
- server/modules/providers/list/agy/acp/agy-acp-permissions.ts (new)
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/shared/base/approval-requests.service.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts (new)
- e2e/agy-permission.spec.ts (new)
- playwright.config.ts
