---
id: gap-routine-architecture-analysis-dup-mcp-gateway-register-seams
title: "architecture-analysis: archguard duplicate group b9ff4758 (17 lines / 77
  tokens / 4 statements): the writeTools and residentTools `register` seam
  arrows are byte-identical, includi"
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
archguard duplicate group b9ff4758 (17 lines / 77 tokens / 4 statements): the writeTools and residentTools `register` seam arrows are byte-identical, including the repeated null-principal guard and the audited(...) argument list.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795866607403` · ts `2026-11-28T11:50:07.403Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`register`
- 涉及文件：
- `server/modules/mcp-gateway/mcp-gateway.transport.ts:257`
- `server/modules/mcp-gateway/mcp-gateway.transport.ts:281`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract one makeRegister(seam) factory that closes over principal and audited, then bind it for both writeTools and residentTools; AC: group b9ff4758 no longer appears at minStatements=4/minTokens=20 and mcp-gateway transport tests stay green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-28T11:50:07.403Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-mcp-gateway-register-seams`（routine `architecture-analysis`，runId `architecture-analysis-1795866607403`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/mcp-gateway/mcp-gateway.transport.ts`
- `tasks/gap-routine-architecture-analysis-dup-mcp-gateway-register-seams.md`