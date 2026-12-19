---
id: gap-routine-architecture-analysis-dup-jsonl-row-readers-discussion-liaison
title: "architecture-analysis: Fresh 2026-12-19 archguard duplicate scan of the
  server scope reports exactly 1 group (hash 52e19b19eaf72c41, 184 tokens / 16
  statements / 21 lines): readRow"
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
Fresh 2026-12-19 archguard duplicate scan of the server scope reports exactly 1 group (hash 52e19b19eaf72c41, 184 tokens / 16 statements / 21 lines): readRows is byte-identical in discussion-records.ts:125-145 and liaison-store.ts:46-66 except the corruption label ('discussion' vs 'liaison'); the adjacent appendRow pair (:147 / :68) is identical too but sits below the 6-statement floor. src and shared scans report 0 groups.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797649332436` · ts `2026-12-19T03:02:12.436Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|dup-jsonl-row-readers-discussion-liaison`
- 观测符号：`readRows`、`appendRow`
- 涉及文件：
- `server/modules/discussions/discussion-records.ts:125`
- `server/modules/liaison/liaison-store.ts:46`
- `server/modules/discussions/discussion-records.ts:147`
- `server/modules/liaison/liaison-store.ts:68`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Extract one JSONL store helper (readJsonlRows/appendJsonlRow taking a store label for the corruption message) into server/shared/utils next to parseJsonObjectRecord, import it from both stores, add accept/corrupt/ENOENT/append unit readings, and re-scan to 0 groups.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|dup-jsonl-row-readers-discussion-liaison` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-19T03:02:12.436Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-jsonl-row-readers-discussion-liaison`（routine `architecture-analysis`，runId `architecture-analysis-1797649332436`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/discussions/discussion-records.ts`
- `server/modules/liaison/liaison-store.ts`
- `tasks/gap-routine-architecture-analysis-dup-jsonl-row-readers-discussion-liaison.md`