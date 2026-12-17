---
id: gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26
title: "architecture-analysis: modules/chat/transcript is 26 direct files / 31
  entities / 5,623 lines — above the tooManyFiles floor (>=20); prior chat tasks
  fixed the tools/transcript cyc"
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
modules/chat/transcript is 26 direct files / 31 entities / 5,623 lines — above the tooManyFiles floor (>=20); prior chat tasks fixed the tools/transcript cycle and the utils/transcript leaf but never split this flat render directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797472660140` · ts `2026-12-17T01:57:40.140Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-src-chat-transcript-flat-26`
- 观测符号：`ChatMessagesPane`、`MessageComponent`、`ToolGroupContainer`、`useLazyRowLayoutLatch`、`TRANSCRIPT_CLOSED_SURFACES`
- 涉及文件：
- `src/modules/chat/transcript/ChatMessagesPane.tsx:859`
- `src/modules/chat/transcript/MessageComponent.tsx:913`
- `src/modules/chat/transcript/ToolGroupContainer.tsx:166`
- `src/modules/chat/transcript/useLazyRowLayoutLatch.ts:42`
- `src/modules/chat/transcript/closedSurfaceInventory.ts:60`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split into transcript/rows (MessageComponent, ToolGroupContainer, LazyMessageRow, rowMessageCount), transcript/selection (TranscriptSelectionAction, MessageCopyControl, MessageSpeakControl) and transcript/history (OlderHistoryBar, OlderHistoryNotice, useOlderHistoryNotice, useLazyRowLayoutLatch) behind index.ts barrels; AC: each leaf fileCount<20, no new directory SCC, and the transcript vitest suite + typecheck are green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-src-chat-transcript-flat-26` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-17T01:57:40.140Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-src-chat-transcript-flat-26`（routine `architecture-analysis`，runId `architecture-analysis-1797472660140`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat/transcript/ChatMessagesPane.tsx`
- `src/modules/chat/transcript/MessageComponent.tsx`
- `src/modules/chat/transcript/ToolGroupContainer.tsx`
- `src/modules/chat/transcript/useLazyRowLayoutLatch.ts`
- `src/modules/chat/transcript/closedSurfaceInventory.ts`
- `tasks/gap-routine-architecture-analysis-god-package-src-chat-transcript-flat-26.md`