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

- [x] `supportsMessageEditing:true` + 未带 `transcriptAnchorId` 的 user 行：不渲染 `message.editAsNew` 铅笔（或渲染为明确禁用且不触发 `beginEditAsNewMessage` 的控件）；测试断言该行没有可发送的 fallback 入口。
- [x] `supportsMessageEditing:true` + 带 anchor 的 user 行：仍渲染“编辑并重发”，点击后 `beginEditMessage` 收到该 anchor，发送帧为 `chat.edit-send`。
- [x] `supportsMessageEditing:false` 的非编辑 provider：显式“编辑为新消息”入口仍存在且可发送一次 `chat.send`（回归）。
- [x] `editAsNewSource` 存在时，按 Enter / 点击 composer 发送 / dock send 都不产生 `chat.send` 帧，banner 保持显示；只有点击 `edit-as-new-confirm` 才产生恰好一次 `chat.send`，并在发送后清空 `editAsNewSource`。
- [x] Cancel 清空 banner、不发送；切换会话或开始新的编辑时 `editAsNewSource` 被清空，不会把旧文本带到新 scope。
- [x] `npx vitest run src/modules/chat/tests/editAsNewFallback.test.tsx src/modules/chat/tests/codebuddyEditResend.test.tsx` exit 0；`npm run typecheck` exit 0。
- [x] 负控制：恢复“editable provider 的未锚定行也渲染 fallback” → 第 1 条红；恢复 Enter 直接发送 → 第 4 条红；恢复后全绿。

## DoD

真实 app：在一个 editable provider 会话里制造未带 anchor 的 user 行（中止后未刷新，或使用历史 fixture），该行不得出现会把消息追加为新轮的铅笔；带 anchor 的行仍能真正替换。再在不可编辑 provider（如 agy/dsh）里确认 fallback 仍可用，且必须点 banner 的 `Send as new message` 才发出。贴两种 provider 的页面截图、WS 帧（`chat.send` / `chat.edit-send`）、以及 Enter 被拦截而 confirm 才发送的读数。只有单测绿不算达成。

### 真实页面读数（隔离实例 :4633 + worktree vite :5199，Chromium 1280×900）

数据面：capability matrix 是隔离实例真实 `/api/providers/capabilities` 答案（codebuddy `supportsMessageEditing:true`，dsh `false`）。editable 臂用事故会话 `0b1e5dc3-b889-4d4c-a45b-142a6164cabe`（provider=codebuddy），非编辑臂用 dsh 会话 `45d7518c-c164-42fb-9b18-1e3299875eed`；transcript 在 HTTP 边界（`/api/providers/sessions/:id/messages`）以历史 fixture 供给：editable 臂含一条带 `transcriptAnchorId` 的 user 行、一条无 anchor 的 user 行和一条 assistant 行；dsh 臂含一条无 anchor 的 user 行。WS 帧由浏览器侧 `WebSocket.send` 补丁记录，页面其余部分（ChatInterface、MessageComponent、真实 composer hook、认证 WebSocket）全部是 worktree 的 shipped 代码。

| 读数 | editable（codebuddy） | 非编辑（dsh） |
| --- | --- | --- |
| matrix `supportsMessageEditing` | true | false |
| 带 anchor 行 “Edit and resend” 数 | 1 | n/a |
| 带 anchor 行 as-new 数 | 0 | n/a |
| 未锚定行 as-new 数 | 0 | 1 |
| 未锚定行任意 Edit 铅笔数 | 0 | 1 |
| 点击编辑后 composer | `anchored question` | `dsh historical question` |
| banner 显示 | n/a | 是 |
| Enter 后 `chat.send` 增量 | （编辑路径）0 | 0 |
| Enter 后 banner | n/a | 仍显示 |
| confirm 后 `chat.send` 增量 | 0 | 1 |
| confirm 后 `chat.edit-send` 数 | 1 | 0 |
| 发送帧 | `chat.edit-send`，anchorId=`cb-row-u1` | `chat.send`，anchorId 无 |
| confirm 后 banner | n/a | 消失 |
| 原历史行仍在 | 是 | 是（历史 1 行 + 新行） |

隔离实例边界：拦截的 history 只在 HTTP 边界存在，服务端对 `chat.edit-send` 回 `ANCHOR_NOT_FOUND` 属于该边界（服务端 transcript 里没有这条合成 anchor）；本任务判据读的是客户端发出的帧，不依赖 provider 真正重跑。

截图与原始读数（仓库外）：`/home/yale/quay-evidence/gap-unanchored-user-row-edit-fallback-gate/` — `editable-1-unanchored-no-pencil.png`、`editable-2-anchored-edit-mode.png`、`editable-3-edit-send-frame.png`、`dsh-1-banner.png`、`dsh-2-enter-blocked.png`、`dsh-3-confirmed-send.png`、`readings.json`、`probe.mjs`。

## 验证记录

- 单测：`npx vitest run src/modules/chat/tests/editAsNewFallback.test.tsx src/modules/chat/tests/codebuddyEditResend.test.tsx` → 2 files / 20 tests passed；连同受影响的 `agyEditAndResend.test.tsx`、`editAsNewFallbackWire.test.tsx` 一起跑 → 4 files / 29 tests passed。
- 类型：`npm run typecheck` → exit 0（client + server + scripts 三份 tsconfig）。
- 负控制 1（恢复 editable provider 未锚定行的 fallback）：`ChatInterface` 去掉 `&& !supportsMessageEditing` → `editAsNewFallback.test.tsx > a provider that can edit per row...` 红，AssertionError “an editable provider must not offer the as-new fallback on an unanchored row”；恢复后该文件 5/5 绿。
- 负控制 2（恢复 Enter 直接发送）：`handleSubmit` 去掉 `editAsNewSource && !confirmedEditAsNew → return` → `codebuddyEditResend.test.tsx > with editAsNewSource set, an ordinary submit sends nothing...` 红，AssertionError “an unconfirmed submit must not append a new turn”；恢复后两文件 20/20 绿。
- 兼容臂：`agyEditAndResend.test.tsx` 原先断言 editable provider 的未锚定行保留 as-new 入口，与本任务新契约冲突，已按“editable → 不画铅笔”更新（agy 的真实 capability 是 `supportsMessageEditing:true`，见 `provider-capability-truth-drift.test.ts`），并加入 Touches。
- `oxlint` 仅既有 warning（import 重复、exhaustive-deps 等），无新增 error。
- 续做轮（2026-12-13）：as-new 发送闸门抽到 `src/modules/chat-composer/hooks/useEditAsNewSubmitGate.ts`（行为不变），三个触到上限的文件压回 pin（`useChatComposerState` 1526→1476≤1482、`ChatInterface` 1838→1834≤1834、`MessageComponent` 869→865≤865）；`architecture-ratchet.test.ts` 9/9 绿、`npm run typecheck` exit 0、三个 chat 测试 25/25 绿。

该轴仍暗,理由:本任务只改前端 chat/composer 的入口语义与发送闸门，未新增模块依赖或架构层边；L_G/L_D 读数无变化，任务不含架构层判据。

## Touches

- tasks/gap-unanchored-user-row-edit-fallback-gate.md (self)
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-composer/hooks/useEditAsNewSubmitGate.ts
- src/modules/chat/tests/editAsNewFallback.test.tsx
- src/modules/chat/tests/codebuddyEditResend.test.tsx
- src/modules/chat/tests/agyEditAndResend.test.tsx

## Blocker

**2026-12-13T15:16:46.308Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-composer/hooks/useChatComposerState.ts 1482→1526 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：a44edc4d-517b-4cf2-b1f8-17cb0e4dbb13