---
id: codebuddy-permission-always-allow
title: provider-neutral `scope:'always'` 贯通 UI/WS/MCP，并接通 codebuddy `allow_always`
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-reject-settles-tool-row
---
## Proposal

现状：CodeBuddy 的 ACP 权限请求提供三个选项 `allow_always` / `allow` / `reject`（`docs/proposals/codebuddy-provider-integration.md` §2.5），bridge 也已经能选择 `allow_always`（`server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts:457` 读 `decision.allowAlways` 或 `decision.scope === 'always'`）。但共享决策协议没有这两个字段：

- 前端 `PermissionRequestsBanner` 只发 `rememberEntry`（`src/modules/chat-composer/composer/PermissionRequestsBanner.tsx:25,120`）；
- WebSocket `chat.permission-response` 只转发 `allow/updatedInput/message/rememberEntry`（`server/modules/websocket/services/dispatch/chat-websocket.service.ts:1365-1373`）；
- MCP `approval_answer` 只接受 `allow`（`server/modules/mcp-gateway/tools/approvals/mcp-approvals.ts`）。

结果是：用户点 “Allow & remember” 对 codebuddy 实际只是 Allow once，下一轮同工具仍然弹；MCP 侧也无法选择 `allow_always`。本任务把 `scope:'always'` 做成 provider-neutral 的决策字段，贯通 WebSocket、MCP 与前端；codebuddy 映射到 `allow_always`，Claude 继续走 `rememberEntry`，agy 等只有两选项的 provider 忽略/不展示。

`allow_always` 的会话级持久效果在 M3 仍标 not-evaluated；本任务必须用“同一工具第二次调用不再发 `session/request_permission`”把它变成 measured，而不是只证明“我们回送了 allow_always”。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m3-permission-bridge`（done）不同：M3 建三选项到共享审批的映射；本条补决策作用域从 UI/MCP 到 bridge 的传播与真实效果测量。
- 与 `codebuddy-reject-settles-tool-row` 不同：那条管拒绝后的行终结；本条管“总是允许”的选择与持久效果。
- 与 agy 的两选项映射无关：agy 只有 allow/deny，收到 `scope:'always'` 不应改变其行为，只做回归。

## AC

- [ ] 类型与 WS 臂：`ProviderPermissionDecision`（`server/shared/types/provider-launch.ts:611`）新增可选 `scope?: 'once' | 'always'`（或等价的 `allowAlways?: boolean`）；`chat.permission-response {requestId,allow:true,scope:'always'}` 到达 `providerRuntimeService.resolveToolApproval` 时 scope 原样保留。测试断言 decision 对象逐字包含 scope，而不是只断言 allow。
- [ ] MCP 臂：`approval_answer` 接受可选 `scope:'always'`（以及等价的 `remember:true`，二选一即可），转发到 decision；非法 scope 返回 `INVALID_ARGUMENT`，不得静默降级为 once；`mcp-approvals.test.ts` 覆盖。
- [ ] 前端臂：codebuddy 的审批卡在“可持久允许”时显示 Always allow（或保留 “Allow & remember” 但语义为 always），点击发送 `scope:'always'`；Claude 仍发送 `rememberEntry` 且 `grantClaudeToolPermission` 行为不变；agy 不出现 always 选项（或点击只发 once）。用 provider 能力/descriptor 决定，不得用 `provider === 'codebuddy'` 散落分支。
- [ ] codebuddy fake 臂：fake 的 `session/request_permission` 提供 `allow_always/allow/reject`；客户端 decision `{allow:true,scope:'always'}`；断言 bridge 回送的 `optionId` 是请求里的 `allow_always` id；同一会话第二次调用同工具时 fake 不再发 `session/request_permission`，工具直接执行（marker 落盘）。若 fake 无法模拟会话级白名单，则本 AC 必须由真实 codebuddy 的 DoD 承担，不能放宽为“只回送”。
- [ ] 回归臂：Claude 的 `rememberEntry` 仍进入 `allowedTools`；agy/DSH 在只收到 `allow:true` 时行为不变；`codebuddy-permission-bridge` / `chat-control-*` / `mcp-approvals` 全绿。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts server/modules/mcp-gateway/tests/mcp-approvals.test.ts` exit 0；前端相关 vitest exit 0；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿。
- [ ] 负控制：临时在 WS handler 丢掉 `scope`，AC1/AC4 必须红；恢复后全绿，记录变异 diff。

## DoD

真实 codebuddy 2.190.0 + 真实 app：把权限模式切到 `default`（Ask），发一条会触发 Bash 的 prompt；第一次审批点 Always allow；再发一条**同工具**的 Bash。第二次不得出现审批卡，且两条命令都真的执行（marker/输出可读）；CLI 日志/ACP 帧里能看到 `allow_always` 的选择。若真实 codebuddy 并不把 `allow_always` 持久到会话，必须如实记录为 not-evaluated 并保持任务未完成，不得用 fake 绿代替。另测一次 MCP `approval_answer`（如本机 MCP gateway 可用）带 scope always 的路径。把帧、日志、页面截图贴进 Evidence。

## Touches

- tasks/codebuddy-permission-always-allow.md (self)
- server/shared/types/provider-launch.ts
- server/modules/providers/shared/base/approval-requests.service.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/websocket/services/dispatch/chat-control.contract.ts
- server/modules/mcp-gateway/tools/approvals/mcp-approvals.ts
- server/modules/mcp-gateway/tests/mcp-approvals.test.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- src/modules/chat-composer/composer/PermissionRequestsBanner.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-session/context/PermissionContext.tsx
- src/modules/chat/tests/permissionPromptReplay.test.tsx
- server/modules/websocket/tests/chat-control-wiring.test.ts
- scripts/suite-duration-baseline.tsv
