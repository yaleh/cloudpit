---
id: gap-routine-architecture-analysis-god-package-chat-session-store-60-entities-1200
title: "architecture-analysis: 14 files / 60 entities / fanIn 11 / fanOut 142
  (tooManyEntities); the entity concentration is dominated by sessionStore.ts at
  1,200 lines — ~4.6x its largest"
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
14 files / 60 entities / fanIn 11 / fanOut 142 (tooManyEntities); the entity concentration is dominated by sessionStore.ts at 1,200 lines — ~4.6x its largest sibling (sessionStoreWindow.ts/Slot.ts at 260) — holding one ~930-line createSessionStore factory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797562928651` · ts `2026-12-18T03:02:08.651Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-chat-session-store-60-entities-1200-line-file`
- 观测符号：`createSessionStore`、`mergeSessionRows`
- 涉及文件：
- `src/modules/chat-session/store/sessionStore.ts:262`
- `src/modules/chat-session/store/sessionStore.ts:1192`
- `src/modules/chat-session/store/index.ts:16`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split createSessionStore's body along the command / rows / window / outline concerns into the existing sibling modules (or new ≤260-line siblings), keep index.ts's three re-exports, cap sessionStore.ts at ≤400 lines, and prove no new package/class cycles plus unchanged store tests.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-chat-session-store-60-entities-1200-line-file` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-18T03:02:08.651Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-chat-session-store-60-entities-1200-line-file`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-session/store/sessionStore.ts`
- `src/modules/chat-session/store/index.ts`
- `tasks/gap-routine-architecture-analysis-god-package-chat-session-store-60-entities-1200.md`