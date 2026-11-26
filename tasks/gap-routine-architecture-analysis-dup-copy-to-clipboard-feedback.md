---
id: gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback
title: "architecture-analysis: archguard group 45540a5d (61 tokens / 9 lines):
  copy-text + set-tick + 2s reset + error log is duplicated verbatim between the
  two settings sections, differi"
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
archguard group 45540a5d (61 tokens / 9 lines): copy-text + set-tick + 2s reset + error log is duplicated verbatim between the two settings sections, differing only in the label string

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795693758156` · ts `2026-11-26T11:49:18.156Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`copyEndpoint`、`copySecret`
- 涉及文件：
- `src/modules/settings/tabs/api-settings/sections/McpGatewaySection.tsx:26`
- `src/modules/settings/tabs/api-settings/sections/NewOAuthClientAlert.tsx:26`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract a useCopyFeedback(label) hook; AC: both sections call it and the copied-tick reset plus error-log criteria stay green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-26T11:49:18.156Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-copy-to-clipboard-feedback`（routine `architecture-analysis`，runId `architecture-analysis-1795693758156`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/settings/tabs/api-settings/sections/McpGatewaySection.tsx`
- `src/modules/settings/tabs/api-settings/sections/NewOAuthClientAlert.tsx`
- `tasks/gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback.md`