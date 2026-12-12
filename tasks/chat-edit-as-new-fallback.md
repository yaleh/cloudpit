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

- [x] 对 `supportsMessageEditing:false` 且 provider 无 rewind 会话，历史 user 气泡提供显式操作：把该消息文本回填 composer、标注「旧上下文仍保留」，由用户明确确认后作为新消息发送。
- [x] 操作不得调用 `chat.edit-send`，不得声称已截断历史；不产生 `resumeAnchorId`。
- [x] 文案与 i18n 覆盖中英文；Claude/codebuddy 的真实 rewind 路径不受影响。
- [x] 真实页面：agy 与 dsh 会话各走一遍 fallback，断言新消息可达、旧消息仍在历史、无误导提示；截图。
- [x] 负控制：把 fallback 接到 edit-send 路径后，相关断言必须红。

## DoD

实现 shipped 在 `MessageComponent` / `ChatMessagesPane` / `ChatInterface` / `useChatComposerState` / `useChatProviderState`；文案见 en + zh-CN + zh-TW。验证读数如下。

### 真实页面读数（隔离实例 :4611 + worktree vite :5199，Chromium 1280×900）

数据面：capability matrix 是隔离实例真实 `/api/providers/capabilities` 答案（agy/dsh 均 `supportsMessageEditing:false`）；agy 用扫描到的真实 agy 会话 `039cd2ff-49b6-43a5-8eab-07d97370339a`，dsh 用真实 dsh 会话 `97dff77a-9fdc-4d0b-b5fd-0905b53ceb7e`；两者历史 user/assistant 行在 HTTP 边界（`/messages`）供给，因为隔离用户没有这两个 provider 的运行时凭据/进程。页面其余部分（ChatInterface、MessageComponent、composer hook、认证 WebSocket）全部是 shipped 代码。

| 读数 | agy | dsh |
| --- | --- | --- |
| fallback 控件 `aria-label="Edit as new message"` | 有 | 有 |
| 同一 user 行上的 true edit 控件 | 0 | 0 |
| 点击后 composer 回填 | `agy historical question` | `dsh historical question` |
| 提示文案 | `Sending as a new message — The original message and the rest of this conversation stay in the history; nothing is rewound.` | 同左 |
| 确认后发出的 WS 帧 | `chat.send`，sessionId=`039cd2ff-…` | `chat.send`，sessionId=`97dff77a-…` |
| 帧内 `anchorId` / `options.replacesAnchorId` | 无 / 无 | 无 / 无 |
| `chat.edit-send` 帧数 | 0 | 0 |
| 新消息行可见 | 是 | 是 |
| 发送后旧消息行仍在 | 是（2 行：旧 + 新） | 是（2 行：旧 + 新） |
| 「Replacing an earlier message」误导横幅 | 无 | 无 |
| 服务端接收 | `[Chat] Provider runtime "agy" failed { sessionId: '039cd2ff-…' }` | `[Chat] Provider runtime "dsh" failed { sessionId: '97dff77a-…' }` |

服务端日志是「消息已到达并按该 session 处理」的读数；其后的 provider runtime 失败是隔离实例的已知边界（agy 为防真实模型调用设 `AGY_BIN=/bin/false`，dsh 隔离用户无 resident ACP 凭据），不属于本 fallback 的判据。截图（gitignored 证据目录）：`artifacts/chat-edit-as-new-fallback/agy-1-history.png`、`agy-2-notice.png`、`agy-3-new-message.png`、`dsh-1-history.png`、`dsh-2-notice.png`、`dsh-3-new-message.png`，连同 `readings.json`。

### 负控制 / 单元读数

`editAsNewFallbackWire.test.tsx`：agy fallback → `chat.send` 且无 `anchorId`/`replacesAnchorId`；同文件 positive control（codebuddy anchored edit）→ `chat.edit-send` + `anchorId`。把 fallback 接到 edit-send 路径（例如在 `beginEditAsNewMessage` 里设置 `editingAnchorId`）会让前者两条断言直接变红。`editAsNewFallback.test.tsx`：false 且 capability 已加载才画控件、未加载不画、true rewind provider 仍只画 `Edit and resend`。`npx vitest run src/modules/chat/tests`：158 files / 1272 tests 全绿；locale key-set digest pin 已按新增键重测。

### 与 codebuddy true rewind 的用户可见差异

codebuddy 的 true rewind 会截断被编辑消息及其后的所有 turn（控制面 `rewind` + 磁盘 transcript 截断 + 重新 resume），历史行消失；本 fallback 只把文本拿回 composer，发送走 `chat.send`，旧行与其后全部对话原样留在历史里，页面也不出现「Replacing an earlier message」。Claude/codebuddy 的 `supportsMessageEditing:true` 路径未改：`beginEditMessage` 仍要求 `transcriptAnchorId`，仍发 `chat.edit-send`。

### 落地轮次补记（2026-12-12，round 2）

上一轮 suite-red 的三个 `claude-peer-name-*` / `claude-resident-name-mirror-latency` 红是本分支落后 develop 28 commit 所致，develop 的 `cdddf1b04`（follow CLI 2.1.346 self-adopted peer name and mirror timing）已修；本轮 `git merge develop` 后三文件单独重跑 `tests 3 / pass 3 / fail 0`。`server/shared/tests/architecture-ratchet.test.ts` 的四个 oversize 读数（本任务四个已交付生产文件的真实增行）走该文件自带的 RECORDED CHANGE 通道上调，记录写进 `server/shared/tests/architecture-ratchet.baseline.json` 的 `note`；单跑 `tests 6 / pass 6 / fail 0`。

ADR-007 dark-axis: 该轴仍暗,理由:本任务只改前端 chat/composer 的 fallback 交互与文案，未运行 archguard 图层度量，任务不含架构层判据。

## Touches

- tasks/chat-edit-as-new-fallback.md
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/transcript/MessageComponent.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/chat/tests/editAsNewFallback.test.tsx
- src/modules/chat/tests/editAsNewFallbackWire.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx

## Blocker

**2026-12-12T06:28:06.956Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts:   AssertionError [ERR_ASSERTION]: the frame's title must be the transcript's own newest title byte for byte (frame=null transcript="镜像延迟标题 e4697708 latency title") [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-resident-name-mirror-latency.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts]
- run_id：wk-prod-anchor
- session_id：4123dfb0-d3f0-41fc-89f5-697473a267ed
- 已解除（round 2, 2026-12-12）：peer-name 红随 `git merge develop`（含 `cdddf1b04`）消失；ratchet 四个 oversize 读数按 RECORDED CHANGE 上调并写进 baseline note。