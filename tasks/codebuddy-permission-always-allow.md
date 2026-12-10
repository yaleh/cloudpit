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

- [x] 类型与 WS 臂：`ProviderPermissionDecision`（`server/shared/types/provider-launch.ts:611`）新增可选 `scope?: 'once' | 'always'`（或等价的 `allowAlways?: boolean`）；`chat.permission-response {requestId,allow:true,scope:'always'}` 到达 `providerRuntimeService.resolveToolApproval` 时 scope 原样保留。测试断言 decision 对象逐字包含 scope，而不是只断言 allow。
- [x] MCP 臂：`approval_answer` 接受可选 `scope:'always'`（以及等价的 `remember:true`，二选一即可），转发到 decision；非法 scope 返回 `INVALID_ARGUMENT`，不得静默降级为 once；`mcp-approvals.test.ts` 覆盖。
- [x] 前端臂：codebuddy 的审批卡在“可持久允许”时显示 Always allow（或保留 “Allow & remember” 但语义为 always），点击发送 `scope:'always'`；Claude 仍发送 `rememberEntry` 且 `grantClaudeToolPermission` 行为不变；agy 不出现 always 选项（或点击只发 once）。用 provider 能力/descriptor 决定，不得用 `provider === 'codebuddy'` 散落分支。
- [x] codebuddy fake 臂：fake 的 `session/request_permission` 提供 `allow_always/allow/reject`；客户端 decision `{allow:true,scope:'always'}`；断言 bridge 回送的 `optionId` 是请求里的 `allow_always` id；同一会话第二次调用同工具时 fake 不再发 `session/request_permission`，工具直接执行（marker 落盘）。若 fake 无法模拟会话级白名单，则本 AC 必须由真实 codebuddy 的 DoD 承担，不能放宽为“只回送”。
- [x] 回归臂：Claude 的 `rememberEntry` 仍进入 `allowedTools`；agy/DSH 在只收到 `allow:true` 时行为不变；`codebuddy-permission-bridge` / `chat-control-*` / `mcp-approvals` 全绿。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts server/modules/mcp-gateway/tests/mcp-approvals.test.ts` exit 0；前端相关 vitest exit 0；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿。
- [x] 负控制：临时在 WS handler 丢掉 `scope`，AC1/AC4 必须红；恢复后全绿，记录变异 diff。

## DoD

真实 codebuddy 2.190.0 + 真实 app：把权限模式切到 `default`（Ask），发一条会触发 Bash 的 prompt；第一次审批点 Always allow；再发一条**同工具**的 Bash。第二次不得出现审批卡，且两条命令都真的执行（marker/输出可读）；CLI 日志/ACP 帧里能看到 `allow_always` 的选择。若真实 codebuddy 并不把 `allow_always` 持久到会话，必须如实记录为 not-evaluated 并保持任务未完成，不得用 fake 绿代替。另测一次 MCP `approval_answer`（如本机 MCP gateway 可用）带 scope always 的路径。把帧、日志、页面截图贴进 Evidence。

## Evidence

### 实现落点

- `ProviderPermissionDecision` 增加 `scope?: 'once' | 'always'`；WS `chat.permission-response` 把合法 scope 原样放进 decision 交给 runtime gateway（非法值不转发）；`chat-control.service.answerApproval` 与 MCP `approval_answer` 增加 `scope`（enum `once|always`，非法值 `INVALID_ARGUMENT`，不静默降级）。
- 前端：`ProviderDescriptor.alwaysAllowMode` 声明机制（claude=`remember-entry`、codebuddy=`scope`、其余=`none`）；`ChatInterface` 经 `PermissionContext` 下发该字段，`PermissionRequestsBanner` 只按该字段渲染动作，不含 `provider === 'codebuddy'` 分支。
- codebuddy fake 的三选项与会话级 `autoApprove` 行为未放宽：AC4 的 decision 从真实 `handleChatConnection` 的 `chat.permission-response` 进入 rig 的 approval registry，再交给 bridge。

### AC 读数

- AC1 `chat-control-wiring (e)`：`approvalCalls=[{"requestId":"req-scope","decision":{"allow":true,"scope":"always"}}]`；变异后同一臂读到 `decision={"allow":true}`。
- AC2 `mcp-approvals (g)`：`alwaysIsError=false`、`decision={"allow":true,"scope":"always"}`；`bogusIsError=true code="INVALID_ARGUMENT"`，且该 requestId 的 resolver 调用为 0 次。
- AC3 `permissionPromptReplay`（vitest 5 tests 全绿）：scope 臂点击发送 `{allow:true,scope:'always'}` 且不写 Claude settings；remember-entry 臂发送 `rememberEntry` 且无 scope；none 臂不渲染 Always allow/Allow & remember。
- AC4 `codebuddy-permission-bridge (c2)`：回送 `optionId` 为请求携带的 `allow_always`；第二次同工具 `session/request_permission` 总数仍为 1、第二个 writer 无审批卡、marker 文件落盘。
- AC5 回归：`agy-permission-mode` + `agy-permission-bridge` + `codebuddy-reject-settlement`（19 tests）、`claude-resident-permissions`（2 tests）全绿；agy/DSH 只收 `allow:true` 不变。
- AC6：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts server/modules/mcp-gateway/tests/mcp-approvals.test.ts` → 19 pass / 0 fail；`permissionPromptReplay`、`chatComposerResponsive`、`agyProviderDescriptor` vitest 全绿；`architecture-ratchet` + `server-import-cycle-budget` → 20 pass / 0 fail（oversize 基线内 4 个文件保持原行数，基线未上调）。
- AC7 负控制（变异 diff）：`chat-websocket.service.ts` 的 decision 行由 `rememberEntry: data.rememberEntry, scope: data.scope === 'once' || data.scope === 'always' ? data.scope : undefined,` 改回 `rememberEntry: data.rememberEntry,`。读数：AC1 臂红（`the scope is preserved verbatim on the decision, not reduced to allow`），AC4 臂红（`scope:"always" must select the request-carried allow_always option id`）；恢复后两文件 16 pass / 0 fail。

### DoD：真实 codebuddy 2.190.0 + 真实 app

隔离 HOME + 私有端口 + 本 worktree 的 `dist-server` 构建，真实 Chromium（Playwright）驱动前端；PATH 上的 `codebuddy` wrapper 记录 ACP 双向字节。权限模式经 UI 切到 `Default Mode`（ACP `default` = Ask）。

- UI 臂：首条 `echo CB_ALWAYS_4c0858e9_ONE` 出现审批卡（`01-ui-first-approval-card.png`），点 `Always allow` 后 tool_result 与 transcript 均出现 marker（`02-ui-first-tool-ran.png`）。第二条同工具 `echo CB_ALWAYS_4c0858e9_TWO`：`outcome=settled`、`permissionRequestFrames=0`、`toolResultFrames=1`、marker 可见（`03-ui-second-same-tool-no-card.png`）。
- MCP 臂：会话 B 的首张卡用真实 `/mcp` 的 `approval_answer {requestId, allow:true, scope:'always'}` 回答，返回 `isError=false`（`04-mcp-first-approval-card.png`、`05-mcp-first-tool-ran.png`）；第二条同工具同样 `permissionRequestFrames=0` 且 marker 可见（`06-mcp-second-same-tool-no-card.png`）。
- ACP 读数（`acp-permission-evidence.json`）：`session/request_permission` 2 次，options 两次都含 `allow_always`；client 回送 `{"outcome":"selected","optionId":"allow_always"}` 2 次；`allow_once` 选择 0 次。→ 真实 2.190.0 确实把 `allow_always` 持久到会话，本项为 measured（不是 not-evaluated）。
- 证据文件（`docs/evidence/codebuddy-permission-always-allow/`）：`readings.json`（完整读数）、`acp-permission-evidence.json`（请求/回送摘要）、`acp-frames.log`（ACP 双向原始帧）、`ws-frames.jsonl`（页面 WS 帧）、`server-log.txt`、`probe.mjs`（可复跑探针）、`01`–`06` 六张页面截图。
- 返回码/终端读数：UI 臂 `pass=true`，MCP 臂 `pass=true`，整体 `pass=true`；`pageErrors=[]`。

该轴仍暗,理由:本任务只贯通权限决策字段并测量真实行为，不改变模块分层/依赖结构；architecture-ratchet 与 server-import-cycle-budget 仅作回归且全绿，无可测的 L_D/L_G 增量。

## Touches

- tasks/codebuddy-permission-always-allow.md (self)
- server/shared/types/provider-launch.ts
- server/shared/mcp-contract/approvals.ts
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
- src/shared/constants.ts
- src/modules/chat-composer/composer/PermissionRequestsBanner.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-session/context/PermissionContext.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/permissionPromptReplay.test.tsx
- server/modules/websocket/tests/chat-control-wiring.test.ts
- scripts/suite-duration-baseline.tsv
- docs/evidence/codebuddy-permission-always-allow/probe.mjs
- docs/evidence/codebuddy-permission-always-allow/readings.json
- docs/evidence/codebuddy-permission-always-allow/acp-permission-evidence.json
- docs/evidence/codebuddy-permission-always-allow/acp-frames.log
- docs/evidence/codebuddy-permission-always-allow/ws-frames.jsonl
- docs/evidence/codebuddy-permission-always-allow/server-log.txt
- docs/evidence/codebuddy-permission-always-allow/01-ui-first-approval-card.png
- docs/evidence/codebuddy-permission-always-allow/02-ui-first-tool-ran.png
- docs/evidence/codebuddy-permission-always-allow/03-ui-second-same-tool-no-card.png
- docs/evidence/codebuddy-permission-always-allow/04-mcp-first-approval-card.png
- docs/evidence/codebuddy-permission-always-allow/05-mcp-first-tool-ran.png
- docs/evidence/codebuddy-permission-always-allow/06-mcp-second-same-tool-no-card.png
