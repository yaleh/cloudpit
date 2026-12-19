---
id: gap-routine-architecture-analysis-duplicate-ratchet-fixture-false-zero
title: "architecture-analysis: The committed fixture pins server=0 and cites
  'index.json scopes[].totalGroups', but .archguard/query/duplicates/index.json
  contains only a top-level `entrie"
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
The committed fixture pins server=0 and cites 'index.json scopes[].totalGroups', but .archguard/query/duplicates/index.json contains only a top-level `entries` array (no scopes/totalGroups); the per-scope manifest for the same 2026-12-13T16:24:41.441Z census records server totalGroups=1 (dsh detachSession/closeOneSession), and the fresh 2026-12-19 scan records server=1 (the readRows pair). The duplicateGroups ratchet therefore sits below both the census and the live reading and cannot red on new duplication until a census re-records.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797649332436` · ts `2026-12-19T03:02:12.436Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|duplicate-ratchet-fixture-false-zero`
- 观测符号：`readDuplicateSnapshot`、`compareDuplicateGroups`、`duplicateBaselineFrom`
- 涉及文件：
- `server/shared/tests/fixtures/architecture-ratchet-duplicates.json:5`
- `server/shared/tests/architecture-ratchet.test.ts:677`
- `.archguard/query/duplicates/bcc56acf/manifest.json:11`
- `.archguard/query/duplicates/index.json:1`
- kind：`duplication-ratchet-gap`
- verdict：`confirmed`

## Requested action
Re-record the fixture from each scope's duplicates/<scopeKey>/manifest.json totalGroups (server=1, src=0, shared=0), land the raise as an explicit RECORDED CHANGE (the 0 was a measurement error, not a floor), then dedup the readRows pair and lower to 0; add a false-form test that a listed group reds.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|duplicate-ratchet-fixture-false-zero` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-19T03:02:12.436Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `duplicate-ratchet-fixture-false-zero`（routine `architecture-analysis`，runId `architecture-analysis-1797649332436`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/shared/tests/fixtures/architecture-ratchet-duplicates.json`
- `server/shared/tests/architecture-ratchet.test.ts`
- `.archguard/query/duplicates/bcc56acf/manifest.json`
- `.archguard/query/duplicates/index.json`
- `tasks/gap-routine-architecture-analysis-duplicate-ratchet-fixture-false-zero.md`