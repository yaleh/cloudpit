---
id: gap-pending-approval-request-id-dedup
title: 修复订阅回包中同一待答审批请求的重复显示
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

服务端在 `getPendingApprovalsForSession` 汇总各 provider 结果时按 `requestId` 去重、保留首次出现记录并维持原有顺序（现有函数引用去重可保留）。前端在收到 `chat_subscribed.pendingPermissions` 后先按 ID 去重再写入待答状态。以 ID 识别请求，题目、选项和工具名相同的不同 ID 仍各自作答。

CodeBuddy 发送一条实时待答请求后，Claude、Codex 和 DSH 都可从同一个共享登记表读到该请求。Claude 和 Codex 直接引用同一个读取函数，DSH 的包装函数使现有函数引用去重漏掉第二次读取。订阅回包因此带两条同 ID 记录，前端直接接受快照并渲染两张卡片，提交时按 ID 移除两条。已通过实际 CodeBuddy 审批桥和 WebSocket 处理器复现，观测到实时请求 1 条、订阅回包 2 条且唯一 ID 数为 1、一次提交得到 1 次 provider 回复、剩余待答数为 0。

<!-- dedup-ref --> 与已完成的 `codebuddy-replay-tool-frame-collapse` 相关。该任务覆盖工具事件重放，本任务覆盖订阅回包的待答审批列表。已检查两个目标源文件，无共享 Touches 的开放任务。

## AC

- [ ] **单条 CodeBuddy 请求。** 在 `server/modules/providers/tests/codebuddy-permission-bridge.test.ts` 用真实 CodeBuddy 审批桥、provider 注册表及 WebSocket 订阅/回复处理器验证：一个待答请求经 `chat.subscribe` 后，`chat_subscribed.pendingPermissions` 只含一条对应 ID。加入同 ID 但其他字段不同的聚合输入断言，验证保留首次记录及其原有位置。用 `e2e/ask-user-question-other-input.spec.ts` 驱动页面刷新或重连，验证只显示一张卡片；覆盖含重复 ID 的旧版订阅回包以单独验证客户端兜底。提交后卡片数为 0，服务端对该 ID 只结算一次且无剩余待答。以下两个命令均应退出 0：`npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts` 及 `bash scripts/with-memory-cap.sh playwright test e2e/ask-user-question-other-input.spec.ts --workers=1 --grep pending-approval`。
- [ ] **同题、不同 ID。** 在同一份浏览器回归文件中加入第二个 `pending-approval` 场景，订阅回包包含题目和选项相同、ID 不同的两条请求，断言两张卡片均显示且保持回包顺序。提交第一张后，断言第二张仍可选择并提交，记录两次提交分别使用各自的 ID。上述 Playwright 命令退出 0，报告中两个 `pending-approval` 场景均通过。

## DoD

- 在运行中的 Cloudpit 会话中走完两条用例，记录订阅回包的请求 ID、卡片计数及提交后的服务端结算次数。保留可重跑的回归命令及输出，单条请求场景应能在两个去重入口分别失效时揭示对应回归。
- 用 MCP 浏览器在真实运行的页面上操作刷新或重连、选择、提交及第二张卡片继续作答。将截图保存到 `tmp/` 并贴入任务证据。
- 存在可用 UI 场景时，运行 `node scripts/ui-scenario.mjs <scenario.json> …`，将 JSON 报告和检查点截图贴入任务证据。

## Touches

- `server/modules/providers/services/provider-runtime.service.ts`
- `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts`
- `server/modules/providers/tests/codebuddy-permission-bridge.test.ts`
- `e2e/ask-user-question-other-input.spec.ts`
- `tasks/gap-pending-approval-request-id-dedup.md`
