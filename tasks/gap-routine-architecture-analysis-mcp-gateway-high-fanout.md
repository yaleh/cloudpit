---
id: gap-routine-architecture-analysis-mcp-gateway-high-fanout
title: "architecture-analysis: 16 files with 240 outbound cross-package
  relations; the two registry files alone fan out 64 and 48 relations, and
  tools/read adds another 211."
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
16 files with 240 outbound cross-package relations; the two registry files alone fan out 64 and 48 relations, and tools/read adds another 211.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`registerMcpReadTools`、`registerMcpWriteTools`
- 涉及文件：
- `server/modules/mcp-gateway/mcp-read-tools-registry.ts:140`
- `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:337`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split the gateway registry into per-domain registrars that each import one domain service, keeping the gateway root on contracts only; AC: mcp-gateway package fanOut < 100.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `mcp-gateway-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/mcp-gateway/mcp-read-tools-registry.ts`
- `server/modules/mcp-gateway/mcp-gateway.write-tools.ts`
- `tasks/gap-routine-architecture-analysis-mcp-gateway-high-fanout.md`