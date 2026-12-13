---
id: gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth
title: "architecture-analysis: Fresh scope 93e0a992: hooks is now 30 files / 82
  entities / 10,067 LOC with fanOut 276, up from the 17 files / 42 entities /
  9,355 LOC recorded by the routin"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
Fresh scope 93e0a992: hooks is now 30 files / 82 entities / 10,067 LOC with fanOut 276, up from the 17 files / 42 entities / 9,355 LOC recorded by the routine finding at 2026-12-12T16:22:35Z (git shows refactors moving React-free owners in), and past the <10,000-LOC-per-chat-directory cap set by the done split task gap-routine-architecture-analysis-god-package-src-chat (chat-session was then 25 files / 9,539 LOC).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797178988721` · ts `2026-12-13T16:23:08.721Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-hooks-regrowth`
- 观测符号：`useSessionStore`、`createSessionStore`、`useChatSessionState`、`createChatSessionLifecycle`、`createTranscriptScrollController`、`createChatSessionOutbox`
- 涉及文件：
- `src/modules/chat-session/hooks/sessionStore.ts:247`
- `src/modules/chat-session/hooks/useSessionStore.ts:23`
- `src/modules/chat-session/hooks/useChatSessionState.ts:17`
- `src/modules/chat-session/hooks/transcriptScrollController.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the transcript-scroll controllers and the session-store rows/window/outbox modules into sibling leaves under chat-session/ with their own barrels; AC: hooks fileCount < 20 and LOC < 10,000, no new directory SCC, and the fanOut re-measured after the split.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-hooks-regrowth` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-13T16:23:08.721Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-hooks-regrowth`（routine `architecture-analysis`，runId `architecture-analysis-1797178988721`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/hooks/sessionStore.ts`
- `src/modules/chat-session/hooks/useSessionStore.ts`
- `src/modules/chat-session/hooks/useChatSessionState.ts`
- `src/modules/chat-session/hooks/transcriptScrollController.ts`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-hooks-regrowth.md`