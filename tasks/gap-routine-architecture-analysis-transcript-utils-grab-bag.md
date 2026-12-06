---
id: gap-routine-architecture-analysis-transcript-utils-grab-bag
title: "architecture-analysis: modules/chat-transcript/utils/transcript is 16
  flat files / 49 entities / 2,570 lines at fanOut 77 against fanIn 3 (one
  entity below the detector floor), mix"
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
modules/chat-transcript/utils/transcript is 16 flat files / 49 entities / 2,570 lines at fanOut 77 against fanIn 3 (one entity below the detector floor), mixing message transforms, tool grouping, work-segment grouping, selection store, search locator and syntax-highlight theming in one utils directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`groupWorkSegments`、`isWorkSegmentMember`、`transcriptSelectionStore`、`setTranscriptSelection`、`parseToolPayload`
- 涉及文件：
- `src/modules/chat-transcript/utils/transcript/workSegments.ts:103`
- `src/modules/chat-transcript/utils/transcript/transcriptSelectionStore.ts:25`
- `src/modules/chat-transcript/utils/transcript/messageTransforms.ts:113`
- `src/modules/chat-transcript/utils/transcript/toolGrouping.ts:12`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split the utils directory by concern into formatting/, grouping/, selection/ and search/ leaves behind barrels; AC: archguard reports each leaf <= 8 files and <= 25 entities, the transcript vitest suite is green, and no new directory SCC appears in frontend-import-cycle-budget.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `transcript-utils-grab-bag`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-transcript/utils/transcript/workSegments.ts`
- `src/modules/chat-transcript/utils/transcript/transcriptSelectionStore.ts`
- `src/modules/chat-transcript/utils/transcript/messageTransforms.ts`
- `src/modules/chat-transcript/utils/transcript/toolGrouping.ts`
- `tasks/gap-routine-architecture-analysis-transcript-utils-grab-bag.md`