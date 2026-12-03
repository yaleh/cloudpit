---
id: gap-routine-architecture-analysis-dup-format-timestamp-helpers
title: "architecture-analysis: archguard group 8825743286c6e5be: formatTimestamp
  and formatUpdatedAt are byte-identical except the null fallback ('never' vs
  '—') (54 tokens / 8 lines); the"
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
archguard group 8825743286c6e5be: formatTimestamp and formatUpdatedAt are byte-identical except the null fallback ('never' vs '—') (54 tokens / 8 lines); the distinction is a parameter, not a second implementation.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796298777147` · ts `2026-12-03T11:52:57.147Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`formatTimestamp`、`formatUpdatedAt`
- 涉及文件：
- `src/modules/quay/QuayPanel.tsx:144`
- `src/modules/quay/QuayPanel.tsx:160`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Collapse into formatNullableTimestamp(value, fallback) with two thin call sites; AC: one date-parse implementation, both placeholders preserved, QuayPanel tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-03T11:52:57.147Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-format-timestamp-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1796298777147`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/quay/QuayPanel.tsx`
- `tasks/gap-routine-architecture-analysis-dup-format-timestamp-helpers.md`