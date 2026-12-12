---
id: agy-dsh-edit-anchor-readiness
title: 核实 agy/dsh 编辑锚点与 rewind 可行性，具备条件才翻 supportsMessageEditing
status: ready
labels:
  - gap
  - investigation
  - agy
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

codebuddy 的编辑重发有隐藏 CLI 控制面（`--resume-session-at` / `--rewind-files` / stream-json `rewind`），磁盘截断靠 `truncateCodebuddyTranscriptAtUserMessage` 单独完成（见 `tasks/codebuddy-edit-resend-rewind.md` Evidence）。agy/dsh 目前没有等价读数：ACP 契约里 dsh 只有 `session/new/list/resume/close/set_config_option/prompt` + `session/cancel`，`session/load` 未注册；docs/proposals 中 grep checkpoint/rewind 无结果。

## AC

- [ ] 实测确认 agy 与 dsh 各自是否存在可定位到 user message 的回退/截断机制（ACP 方法、CLI 隐藏参数、journal checkpoint 事件），给出逐字读数或明确「not-evaluated/不存在」。
- [ ] 若存在：给历史 user 行写 `transcriptAnchorId`，实现 `resolveEditAnchor` 与安全的 `rewindSession`（磁盘截断 + binding 替换 + resident host 重开），并通过真实 reload 断言旧行消失。
- [ ] 若不存在：保持 `supportsMessageEditing:false`，在文档中写明理由，并把用户可达性交给 `chat-edit-as-new-fallback`。
- [ ] 负控制：未证明磁盘截断就翻 true 时，reload 断言必须红。

## DoD

贴 agy/dsh 的 CLI/ACP 实测命令与输出、journal 行样本、结论（支持/不支持 rewind）与截图；不接受「按钮出现」作为达成。

## Touches

- tasks/agy-dsh-edit-anchor-readiness.md
- server/modules/providers/list/agy/acp/agy-acp-connection.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/websocket/services/dispatch/chat-edit-preparation.service.ts
