---
id: gap-agy-edit-first-message
title: "agy edit-and-resend Phase 1: first user message rewinds by detaching to
  a fresh conversation"
status: ready
labels:
  - gap
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
Phase 1：让 agy 的第一条 user message 支持“编辑并重发”，只走不需要 fork、不需要 transcript projection 的空会话路径，直接覆盖“回到会话开头空白再发送”的原始诉求。

- `AgySessionsProvider.fetchHistory` 在完整消息列表中给**第一条** `USER_INPUT` 行附 `transcriptAnchorId = agy-user-<stepIndex>`；后续 user 行不附（`SYSTEM_MESSAGE` 入站行也不附）。
- `resolveEditAnchor(sessionId, anchorId)` 只认这条首条 anchor，返回 `{found:true, resumeThroughId:null}`；其它 anchor 返回 `{found:false}`。
- `rewindSession(sessionId, null)` 调用 `sessionBindingService.detachForEdit(sessionId)`：同一个事务里把旧 provider conversation 记入 `superseded_provider_sessions` 并清空 `provider_session_id` / `jsonl_path`。下一次 run 没有绑定，agy host driver 走 `session/new` 开全新对话；旧会话文件保留但不属于任何 app session。
- `AgySessionSynchronizer.indexSummary` 在 `createSession` 前检查 `sessionsDb.isProviderSessionSuperseded(conversationId, 'agy')` 并跳过，避免服务重启后的全量扫描把被编辑掉的旧 conversation 重新索引成侧栏会话。
- `provider-capabilities.service.ts` 把 agy 的 `supportsMessageEditing` 翻 true，并更新 596-610 的实测注释：Phase 1 只有首条可编辑，Phase 2 由 fork + projection 泛化；`supportsSessionForking` 保持 false（用户可见的分支按钮是另一件事）。
- 前端改为消息级二选一：`ChatInterface` 对可编辑 provider 同时传 `onEditMessage` 与 `onEditAsNewMessage`；`MessageComponent` 在行有 `transcriptAnchorId` 时只显示“编辑并重发”，否则显示“编辑为新消息”。这样 Phase 1 的后续行仍保有现有 fallback，不会被裸翻 flag 丢掉。
- 更新已有负向判据：`chat-edit-send.test.ts` 与 `provider-capability-truth-drift.test.ts` 目前断言 agy 不支持编辑，必须改成“agy 首条 anchor 起 run / 后续 anchor 拒绝 / dsh、cursor 仍 `EDIT_NOT_SUPPORTED`”，并保留 truth-drift 的 flag↔facet 闸门。

蓝图与依据：Codex 的 `resolveEditAnchor`/`rewindSession(null)` → `detachForEdit` 是同一路径（`codex-sessions.provider.ts:1853-1925`，`session-binding.service.ts:111`）；agy user 行 id 已是 `agy-user-<stepIndex>`（`agy-transcript-normalize.ts:112,128`）；第一条没有前缀，因此不需要 T3 的 fork/projection。

<!-- dedup-ref -->
Related: `agy-dsh-edit-anchor-readiness`（done）结论是“原样不可安全 rewind”。本任务只做首条消息的空会话重置，不依赖 fork/projection；T3 再把它泛化到任意 user 行。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-edit-first-message.test.ts` exits 0，且断言：只有第一条 `USER_INPUT` 行有 `transcriptAnchorId`；`resolveEditAnchor` 对它返回 `{found:true,resumeThroughId:null}`，对后续 user 行返回 `{found:false}`；`rewindSession(sessionId,null)` 调用 `detachForEdit` 后 `provider_session_id` 与 `jsonl_path` 为空，旧 provider id 出现在 `superseded_provider_sessions`。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exits 0，历史读取的行数、顺序和内容不变。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-edit-send.test.ts` exits 0：agy 首条 anchor 启动 edit run 并发出 `history_truncated`；agy 后续 anchor 被拒；dsh/cursor 仍回 `EDIT_NOT_SUPPORTED` 且不启动 run。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-capability-truth-drift.test.ts` exits 0：agy 的 `supportsMessageEditing:true` 只有在 `resolveEditAnchor` 与 `rewindSession` 两个 facet 都存在时才通过。
- [x] `bash scripts/with-memory-cap.sh vitest run src/modules/chat/tests/editAsNewFallback.test.tsx src/modules/chat/tests/editAsNewFallbackWire.test.tsx` exits 0：有 anchor 的行只显示“编辑并重发”，无 anchor 的行只显示“编辑为新消息”，两者不同时出现。
- [x] `npx tsc --noEmit -p server/tsconfig.json && npx tsc --noEmit -p tsconfig.json` exits 0。
- [x] 负控制：伪造一个非首条 anchor 调 `chat.edit-send` 返回 anchor-not-found，不启动 run、不发 `history_truncated`、不改绑定。

## DoD
在真实浏览器中打开一个至少 3 条 user message 的 agy 会话：第一条显示“编辑并重发”，后续行仍显示“编辑为新消息”。编辑第一条并重发时，WebSocket 帧是 `chat.edit-send`（不是 `chat.send`），服务端发出 `history_truncated`，新 run 走 `session/new`；reload 后 transcript 只剩新的首条及其回答。旧 agy conversation 仍在磁盘，但已进 `superseded_provider_sessions`，不出现在侧栏，且服务重启后的全量扫描不会再索引它。附 WS 帧、retirement 行、reload 前后 transcript。明确不声称支持任意行编辑；后续行按设计保留 as-new，等 T3/T4。

该轴仍暗,理由:Phase 1 只改首条消息编辑行为与消息级 UI 二选一，未改包/目录结构或跨模块依赖，无 L_D/L_G 可比较的 archguard 读数。

## Touches
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/MessageComponent.tsx
- server/modules/providers/tests/agy-edit-first-message.test.ts (new)
- server/modules/websocket/tests/chat-edit-send.test.ts
- server/modules/providers/tests/provider-capability-truth-drift.test.ts
- src/modules/chat/tests/editAsNewFallback.test.tsx
- src/modules/chat/tests/editAsNewFallbackWire.test.tsx
- scripts/suite-duration-baseline.tsv
- tasks/gap-agy-edit-first-message.md
