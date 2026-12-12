---
id: chat-edit-as-new-fallback
title: 为无 rewind 能力的 provider 提供显式「编辑为新消息」fallback
status: ready
labels:
  - gap
  - feature
  - chat
parent: null
children: []
extra: {}
---
## Proposal

用户发现 agy/dsh 会话的历史 user message 无法编辑重发。根因与 codebuddy 修复前同构：`supportsMessageEditing:false`（agy `:566`、dsh `:484`）+ 无 `transcriptAnchorId` + sessions facet 无 `resolveEditAnchor`/`rewindSession`，`ChatInterface.tsx:1514` 因此不传 `onEditMessage`。但 ACP 实测契约没有 rewind/checkpoint 动词（dsh 的 `session/load` 未注册），短期内不能诚实翻 true。

`codebuddy-edit-resend-rewind` 明确规定：磁盘截断不可靠时，fallback 只能是显式「Edit as new message」并提示旧消息仍在上下文，绝不能伪装成 true rewind。当前代码库没有任何此类 fallback（`grep edit as new|as new message|editAsNew` 为空）。

## AC

- [ ] 对 `supportsMessageEditing:false` 且 provider 无 rewind 会话，历史 user 气泡提供显式操作：把该消息文本回填 composer、标注「旧上下文仍保留」，由用户明确确认后作为新消息发送。
- [ ] 操作不得调用 `chat.edit-send`，不得声称已截断历史；不产生 `resumeAnchorId`。
- [ ] 文案与 i18n 覆盖中英文；Claude/codebuddy 的真实 rewind 路径不受影响。
- [ ] 真实页面：agy 与 dsh 会话各走一遍 fallback，断言新消息可达、旧消息仍在历史、无误导提示；截图。
- [ ] 负控制：把 fallback 接到 edit-send 路径后，相关断言必须红。

## DoD

贴 agy/dsh 真实页面读数与截图；说明与 codebuddy true rewind 的用户可见差异。

## Touches

- tasks/chat-edit-as-new-fallback.md
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/i18n/locales/en/chat.json
