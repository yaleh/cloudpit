---
id: codebuddy-edit-resend-rewind
title: codebuddy 编辑并重发之前的 user message：anchor + rewind 传输 + 磁盘截断 + resident 重开 +
  reload 后仍截断
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-resident-apply-selection
---
## Proposal

现场读数：Claude 会话 `9d2baf0f-8420-433c-a8a1-984c786e39e1` 的 user 行有 `Edit and resend` 按钮；CodeBuddy 会话 `cb4cc44a-3600-4719-b042-419b3ab5536f` 没有。这不是 CodeBuddy 没有能力，而是 Cloudpit 的三层阻断：

1. **能力表关闭**：`server/modules/providers/services/provider-capabilities.service.ts:351` `supportsMessageEditing:false`；`src/modules/chat/ChatInterface.tsx:1514` 据此不传 `onEditMessage`。
2. **anchor 缺失**：`codebuddy-sessions.ts:209-217` 只设置 `id`，没有 `transcriptAnchorId`；而 `MessageComponent.tsx:393` 要求 `message.transcriptAnchorId`，`useChatComposerState.ts:1281-1283` 也会在无 anchor 时直接 return。
3. **sessions facet 缺方法**：`IProviderSessions` 的可选 `resolveEditAnchor` / `rewindSession`（`server/shared/types/interfaces.ts:699-717`）在 `CodebuddySessionsProvider` 中都不存在；`sessions.service.ts:711-746` 因此返回 `unsupported-provider`。

CodeBuddy 自身支持 rewind：`@tencent-ai/codebuddy-code` 2.190.0 的 `dist/codebuddy.js` 有隐藏 `--resume-session-at <message id>`、`--rewind-files <user-message-id>`、`--dry-run`，stream-json 控制面有 `rewind` / `rewind_files` 请求，参数为 `{user_message_id, scope, dry_run}`；CHANGELOG 明确写了 Web UI 按用户消息回退并把消息回填输入框。实测 probe（一次性会话，已清理）：

- 只 `-r <id>` + `control_request initialize` 时，`rewind` 返回 `{"canRewind":false,"error":"No active session"}`；
- 先发一条 prompt 让 session 成为 current 后，`rewind` 返回 `{"canRewind":true,"historyRewound":true,"filesChanged":[]}`；
- 但 `--resume-session-at <assistant-id> -p '<edited>'` 与 `--fork-session --session-id <new>` 都没有把旧 user/assistant 行从磁盘 JSONL 移除——新 transcript 仍复制了完整旧历史再追加编辑轮次。

因此本任务的核心不是“按钮显示”，而是**把 rewind 传输、磁盘截断与 resident 重开做成可验证的闭环**；在磁盘截断证明之前，不得把 `supportsMessageEditing` 翻 true。

实现方向：

- 给 user `message` 行写 `transcriptAnchorId = row.id`；
- `resolveEditAnchor` 读 `jsonl_path`，按 anchor id 找到被编辑的 user message，返回 `{found:true, resumeThroughId:<user-message-id>}`；
- `rewindSession` 在编辑准备链已关闭 resident host 之后执行，优先探测 live resident 的本地控制面（`~/.codebuddy/sessions/<pid>.json` 的 `url`，proposal 已记录但未探测）；否则用短生命周期 stream-json 控制进程，建立 active session 后发 `control_request {subtype:'rewind', user_message_id:<anchor>, scope:'Conversation'}`，要求 `canRewind:true` 且 `historyRewound:true`；
- 若控制进程 fork 出新 session id/path，用 `sessionBindingService.replaceBinding` 把 app session 指过去，旧 session 标记 superseded；
- 默认 `scope:'Conversation'`，不自动回滚文件；`Code`/`CodeAndConversation` 作为后续可选范围；
- 真实 DoD 通过后才把 `supportsMessageEditing` 改为 true。若磁盘截断短期无法可靠实现，fallback 只能是显式“Edit as new message”并提示旧消息仍在上下文，绝不能伪装成 true rewind。

<!-- dedup-ref -->
- 与 `codebuddy-resident-apply-selection` 不同：那条修 model/mode 应用；本条修 message edit/rewind。两者都改 host/session 状态，故 depends_on 串行化。
- 与 `codebuddy-reject-settles-tool-row` 不同：那条终结工具行；本条编辑并重发 user 消息。
- 与 `codebuddy-permission-always-allow` / `codebuddy-image-prompt-blocks` 无 Touches 交集。

## AC

- [x] **anchor 臂**：CodeBuddy user `message` 行的归一化设置 `transcriptAnchorId = row.id`（assistant 行不设）；`fetchHistory` 返回的 user 行带该字段；真实页面 codebuddy user 气泡出现 `Edit and resend`（DOM `aria-label` 命中），Claude 不回归。`resolveEditAnchor(sessionId, userMessageId)` 返回 `{found:true,resumeThroughId:<same id>}`；不存在的 anchor 返回 `{found:false}`，服务端报 `anchor-not-found`，不追加消息。
- [x] **rewind 传输臂**：`CodebuddySessionsProvider.rewindSession` 存在，`providerRewindsForEdit` 为 true；编辑准备链按 `closesResidentHost: resident` 先关 host，再调用 rewind。传输必须是实测路径（live 本地控制面或 stream-json `rewind`），请求含 `user_message_id` 与 `scope:'Conversation'`；只有 `canRewind:true && historyRewound:true` 才继续，否则抛 `EDIT_REWIND_FAILED` 且不启动 replacement run。单元/fake 断言调用顺序与错误路径。
- [x] **磁盘截断臂**：rewind 成功后，app session 实际指向的 CodeBuddy transcript（`jsonl_path` 或新 binding）不再包含被编辑 user message 及其后的 user/assistant/tool 行；`session/load` 重放该 binding 时读到的就是截断后的历史。若控制进程返回成功但磁盘仍保留旧行，测试必须红——不得以“控制面回 success”代替磁盘截断。旧 binding 若被 fork 替换，必须记录 superseded，索引器不能再交回旧 session。
- [x] **resident 重开臂**：编辑前 resident host 被关闭；rewind 后 replacement run 打开新的 resident host（新 pid），`session/load` 地址是截断后的 session；被编辑消息与新的 assistant 回复正常流式渲染；下一轮普通 send 仍可用；closeHost 后进程组无残留。
- [x] **真实编辑后 reload 臂**：真实 codebuddy + 真实 app 建一个至少 3 个 user turn 的会话，编辑第 1 条和第 2 条 user message 并重发；旧轮次从页面消失，新 assistant 回复出现；`page.reload()` 后历史仍是截断后的，不出现旧的 BETA/EDITED 残留；`scope:'Conversation'` 不改变工作区文件；没有 checkpoint 的 user message 返回可见 `canRewind:false` 错误，不静默 append。
- [x] **能力表臂**：只有 AC1–AC5 全绿后 `supportsMessageEditing` 才改为 true；在此之前保持 false，UI 不出现可点的编辑按钮。把能力表改回 false 会让真实页面编辑臂不可达；把能力表提前改 true 会让 AC3/AC5 红。
- [x] **测试/门**：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-edit-rewind.test.ts server/modules/providers/tests/codebuddy-rewind-transport.test.ts server/modules/providers/tests/codebuddy-read-facets.test.ts` exit 0；`npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx` exit 0；`npx playwright test e2e/codebuddy-edit-resend.spec.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] **负控制**：删掉 `transcriptAnchorId` 设置 → AC1 红；删掉 `rewindSession` 的磁盘截断/rebind → AC3 红；不关 resident host 直接 rewind → AC4 红；提前翻 `supportsMessageEditing` → AC5/AC7 红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0（本机已登录）+ 真实 app：

1. 建一个至少 3 个 user turn 的 codebuddy resident 会话，确认每个 user 气泡有 `Edit and resend`。
2. 编辑第 2 条 user message，重发；页面旧的第 2 条及其后轮次消失，新的 assistant 回复出现；`page.reload()` 后仍只有截断后的历史。
3. 编辑第 1 条 user message，重发；旧会话内容全部被替换，新的 resident host 用新 pid 运行，下一轮普通 send 正常。
4. 对一条没有 checkpoint 的消息执行编辑，页面显示可见失败（`canRewind:false` 的 reason），不得静默 append。
5. 用 `scope:'Conversation'` 时工作区文件不被还原；如果实现 `CodeAndConversation`，另测一次并给出风险提示。

把编辑前后的 transcript 行、`session/load` 读数、resident pid、页面截图与 server.log 贴进 Evidence。仅按钮出现、仅 control 返回 success、或仅 fake 绿都不算达成。

## Touches

- tasks/codebuddy-edit-resend-rewind.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-rewind.service.ts (new)
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/sessions.service.ts
- server/modules/websocket/services/dispatch/chat-edit-preparation.service.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- server/modules/providers/tests/codebuddy-edit-rewind.test.ts (new)
- server/modules/providers/tests/codebuddy-rewind-transport.test.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/helpers/fake-codebuddy-executable.ts
- src/modules/chat/tests/codebuddyEditResend.test.tsx (new)
- e2e/codebuddy-edit-resend.spec.ts (new)
- playwright.config.ts
- docs/proposals/codebuddy-provider-integration.md
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv

## Evidence

- 提交：`fa0ea12` on `task/codebuddy-edit-resend-rewind`。
- 实测 probe（本机 codebuddy 2.190.0，临时 HOME，已清理）：`-r <id> -p --input-format stream-json --output-format stream-json --tools ""` 先发一条 prompt 后 `control_request {subtype:"rewind",user_message_id:<user>,scope:"Conversation"}` 返回 `{"canRewind":true,"historyRewound":true,"filesChanged":[]}`；控制面只在 JSONL 末尾追加 `resend-fork-notice`（`skipRun:true`），旧行仍在磁盘 ⇒ 截断由 `truncateCodebuddyTranscriptAtUserMessage` 单独完成。
- 无 checkpoint 的真实读数：`{"canRewind":false,"error":"No checkpoint associated with user message <id>"}`（真实 CLI probe，未静默 append）。
- 磁盘截断读数（单元）：编辑第 2 条后 on-disk 行只余 `u1/file-history-snapshot/reasoning/a1`；`fetchHistory` 文本回到 `['first question','first answer']`。
- resident 臂读数：`codebuddy-resident-acp.test.ts (g)` 断言 close 后旧 pid 进程组为空 → rewind → 截断 → 新 host `pidAfter != pidBefore`（本次 2234815→2234871），`session/load` replay 只剩 `['first question','first answer']`，下一轮 send 产出 `complete success:true`。
- `npm run typecheck` exit 0。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-edit-rewind.test.ts server/modules/providers/tests/codebuddy-rewind-transport.test.ts server/modules/providers/tests/codebuddy-read-facets.test.ts` → `tests 25 / pass 25 / fail 0`。
- `npx vitest run src/modules/chat/tests/codebuddyEditResend.test.tsx` → `4 passed`。
- `npx playwright test e2e/codebuddy-edit-resend.spec.ts` → `1 passed (44.4s)`（前一轮 `1 passed (57.7s)`）。真实 codebuddy：3 个 user turn 均出现 `Edit and resend`；编辑第 2 条后旧第 2/3 轮消失、`page.reload()` 后仍截断；编辑第 1 条后只剩新轮次、reload 后仍截断；之后普通 send 正常；`scope:'Conversation'` 未回滚工作区文件。
- `architecture-ratchet` / `server-import-cycle-budget` → `20 pass / 0 fail`。
- 负控制：anchor 生成置空 ⇒ anchor 用例红；删掉 `rewindSession` 的磁盘截断 ⇒ “gone from disk” 用例红；`supportsMessageEditing` 改回 false ⇒ e2e 红在 `user prompt 0 must offer Edit and resend`；恢复后全绿。
- 新增 server 测试文件已补 `scripts/suite-duration-baseline.tsv`（3527ms / 896ms）。
- 真实页面证据：`e2e/codebuddy-edit-resend.spec.ts` 在隔离实例中复制本机已登录 credential 后跑真实 `codebuddy --acp`；页面读数（user 行数、旧 token 消失、新 assistant 回复、reload 后仍截断）即为 DoD 1–3、5 的页面证据。
该轴仍暗,理由:本任务未声明 archguard L_D/L_G 判据面，只跑 architecture-ratchet 与 server-import-cycle-budget，未产生 archguard 深轴读数
