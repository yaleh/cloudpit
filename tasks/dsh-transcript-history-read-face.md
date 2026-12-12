---
id: dsh-transcript-history-read-face
title: 把 DSH 历史读面接到 DshTranscriptHistoryProvider，刷新后恢复历史
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

M3 已实现 `DshTranscriptHistoryProvider`（`sessions/session-synchronizer.ts:144-236`，fetchHistory 读全文并归一化），但 `provider.ts:171` 与 `provider.registry.ts:41` 仍挂载 M1 的 `DshSessionsProvider`，其 `fetchHistory` 恒返回空（`sessions.ts:252-305`）。M3 的 provider 只被 `session-synchronizer.service.ts:153,206` 用于**写索引**。结果：DSH 会话 page reload 后历史为空（AC-499 已如实记录，未修）。

现场旁证：12:25 的会话 journal 有 265 行、完整答案，但读面拿不到。

## AC

- [ ] registry 中 dsh 的 `sessions` facet 改为按 owner 的 DSH_HOME 构造的 `DshTranscriptHistoryProvider`（不得跨 root 读）。
- [ ] `fetchHistory` 返回归一化后的真实消息、分页、total、hasMore；zstd/malformed 仍显式空但不假装成功。
- [ ] 真实页面：DSH 会话刷新后仍渲染历史消息（含工具行、assistant 正文），不再出现 `0 条`。
- [ ] Claude/codebuddy/agy 的历史读面无回归；`architecture-ratchet` 全绿。
- [ ] 负控制：把 facet 换回 `DshSessionsProvider` 后，刷新历史断言必须红。

## DoD

隔离实例 + 真实 DSH：建一个至少 3 轮 + 工具调用的会话，`page.reload()` 后断言历史消息数与工具行数；贴 WS/API 读数和截图。仅 fake 绿不算达成。

## Touches

- tasks/dsh-transcript-history-read-face.md
- server/modules/providers/list/dsh/sessions.ts
- server/modules/providers/list/dsh/sessions/transcript-reader.ts
- server/modules/providers/list/dsh/sessions/transcript-normalizer.ts
- server/modules/providers/tests/dsh-transcript-history.test.ts
