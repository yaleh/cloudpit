---
id: gap-routine-architecture-analysis-god-package-server-modules-cloud-all-four-thresh
title: "architecture-analysis: 23 direct files / 52 entities / fanIn 33 / fanOut
  91 violate all four god-package thresholds; the flat package mixes the
  cloudflared tunnel lifecycle (5 file"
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
23 direct files / 52 entities / fanIn 33 / fanOut 91 violate all four god-package thresholds; the flat package mixes the cloudflared tunnel lifecycle (5 files) with the remote-access/connector half (18 files); its file-level import graph is acyclic (0 SCCs), so a split does not re-close a directory cycle.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797562928651` · ts `2026-12-18T03:02:08.651Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-server-modules-cloud-all-four-thresholds`
- 观测符号：`createCloudLifecycle`、`createConnectorSession`、`createRemoteAccessService`、`createCloudWiring`、`resolveCloudflaredBinary`
- 涉及文件：
- `server/modules/cloud/index.ts:1`
- `server/modules/cloud/cloud-lifecycle.service.ts:62`
- `server/modules/cloud/remote-access.session.ts:74`
- `server/modules/cloud/remote-access.service.ts:51`
- `server/modules/cloud/cloud-wiring.service.ts:59`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract cloudflared-*.service.ts + cloud-lifecycle.service.ts into cloud/cloudflared/; first move cloud-credentials.store.ts + connector-contract.types.ts into a cloud/contract/ leaf (cloud-lifecycle imports credentials, so a bare two-way split would create a cloud ⇄ cloud/cloudflared parent↔child SCC), then re-run archguard package cycles and require 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-server-modules-cloud-all-four-thresholds` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-18T03:02:08.651Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-modules-cloud-all-four-thresholds`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/cloud/index.ts`
- `server/modules/cloud/cloud-lifecycle.service.ts`
- `server/modules/cloud/remote-access.session.ts`
- `server/modules/cloud/remote-access.service.ts`
- `server/modules/cloud/cloud-wiring.service.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-modules-cloud-all-four-thresh.md`