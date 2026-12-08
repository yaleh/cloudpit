---
id: gap-routine-architecture-analysis-dup-host-live-resolution
title: "architecture-analysis: archguard group b3d585c4 (183 tokens / 14 lines
  at HEAD): liveHostFor is identical in both resident host drivers — own-host
  served-by check, closedHostIds/st"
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
archguard group b3d585c4 (183 tokens / 14 lines at HEAD): liveHostFor is identical in both resident host drivers — own-host served-by check, closedHostIds/state guard, then hostPort snapshot binding scan — with only the local variable name differing.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`liveHostFor`
- 涉及文件：
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:752`
- `server/modules/providers/list/codex/host/codex-host-driver.provider.ts:757`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract own-host/hostPort resolution into a shared host-resolution helper under server/modules/providers/shared and call it from both drivers; AC: single implementation and both providers' resident run/host tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-host-live-resolution`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/codex/host/codex-host-driver.provider.ts`
- `tasks/gap-routine-architecture-analysis-dup-host-live-resolution.md`