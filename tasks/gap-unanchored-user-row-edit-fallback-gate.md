---
id: gap-unanchored-user-row-edit-fallback-gate
title: 未带 anchor 的 user 行不得渲染 fallback 铅笔；edit-as-new 必须经 banner 显式确认才允许发送
status: ready
labels:
  - gap
  - defect
  - chat
parent: null
children: []
extra:
  schema: execution
---
## Proposal

CodeBuddy 现场（会话 `0b1e5dc3-…`，2026-12-13T13:48Z）显示：中止后的 user 气泡是客户端 `local_…` 乐观行，没有 `transcriptAnchorId`。`src/modules/chat/transcript/MessageComponent.tsx:403/418` 对这种行渲染的是“编辑为新消息”fallback，而它与真正的“编辑并重发”共用同一个铅笔图标；`src/modules/chat-composer/hooks/useChatComposerState.ts:950` 的发送帧只由 `editingAnchorId` 决定，fallback 会发 `chat.send`。用户在“编辑重发”的意图下按 Enter，实际得到的是追加一条新消息，旧轮与中断行都保留。

本任务做两层防护：

1. 对 `supportsMessageEditing:true` 的 provider，**未带 anchor 的 user 行不再渲染 fallback 铅笔**。可替换的行仍显示“编辑并重发”；不可替换的 inbound 行要么不显示铅笔，要么显示明确的不可替换说明——但绝不把“追加”伪装成“替换”。`supportsMessageEditing:false` 的 provider（agy/dsh/…）继续保留显式“编辑为新消息”入口。
2. `editAsNewSource` 存在时，**普通发送路径（Enter、composer submit、dock send）不得发送**；只有 banner 的 `Send as new message` 确认按钮（或等价显式确认回调）能发送。当前 `ChatInterface.tsx:1665` 的 banner 只是提示，Enter 仍会走 `submitComposer`，这是本次事故的另一半。

本任务不改变 `chat.edit-send`/rewind，也不改变 P0 的 aborted-complete 刷新；它与 P0 是互补的两条闸门。P0.5 与 P1 会共享 `ChatInterface.tsx` / `MessageComponent.tsx` / `useChatComposerState.ts`，调度器按 Touches 串行即可；两者验收独立，保留为 separate。

<!-- dedup-ref -->
- 与 `chat-edit-as-new-fallback`（done）不同：那条建立 fallback 能力并写 banner；本条把 fallback 限制为“仅不可编辑 provider”，并让 banner 成为唯一发送闸门。
- 与 `codebuddy-edit-resend-rewind`（done）不同：那条是 provider 侧 anchor/rewind；本条是客户端入口语义。
- 与 `gap-abort-complete-history-refresh-anchor` 不同：那条让中止行重新拿到 anchor；本条保证拿不到 anchor 时也不会静默降级。

## AC

- [ ] `supportsMessageEditing:true` + 未带 `transcriptAnchorId` 的 user 行：不渲染 `message.editAsNew` 铅笔（或渲染为明确禁用且不触发 `beginEditAsNewMessage` 的控件）；测试断言该行没有可发送的 fallback 入口。
- [ ] `supportsMessageEditing:true` + 带 anchor 的 user 行：仍渲染“编辑并重发”，点击后 `beginEditMessage` 收到该 anchor，发送帧为 `chat.edit-send`。
- [ ] `supportsMessageEditing:false` 的非编辑 provider：显式“编辑为新消息”入口仍存在且可发送一次 `chat.send`（回归）。
- [ ] `editAsNewSource` 存在时，按 Enter / 点击 composer 发送 / dock send 都不产生 `chat.send` 帧，banner 保持显示；只有点击 `edit-as-new-confirm` 才产生恰好一次 `chat.send`，并在发送后清空 `editAsNewSource`。
- [ ] Cancel 清空 banner、不发送；切换会话或开始新的编辑时 `editAsNewSource` 被清空，不会把旧文本带到新 scope。
- [ ] `npx vitest run src/modules/chat/tests/editAsNewFallback.test.tsx src/modules/chat/tests/codebuddyEditResend.test.tsx` exit 0；`npm run typecheck` exit 0。
- [ ] 负控制：恢复“editable provider 的未锚定行也渲染 fallback” → 第 1 条红；恢复 Enter 直接发送 → 第 4 条红；恢复后全绿。

## DoD

真实 app：在一个 editable provider 会话里制造未带 anchor 的 user 行（中止后未刷新，或使用历史 fixture），该行不得出现会把消息追加为新轮的铅笔；带 anchor 的行仍能真正替换。再在不可编辑 provider（如 agy/dsh）里确认 fallback 仍可用，且必须点 banner 的 `Send as new message` 才发出。贴两种 provider 的页面截图、WS 帧（`chat.send` / `chat.edit-send`）、以及 Enter 被拦截而 confirm 才发送的读数。只有单测绿不算达成。

## Touches

- tasks/gap-unanchored-user-row-edit-fallback-gate.md (self)
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat/tests/editAsNewFallback.test.tsx
- src/modules/chat/tests/codebuddyEditResend.test.tsx
