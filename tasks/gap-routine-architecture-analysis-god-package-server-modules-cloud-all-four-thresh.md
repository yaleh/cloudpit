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
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-modules-cloud-all-four-thresholds`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/cloud-wiring.ts`
- `server/modules/cloud/index.ts`
- `server/modules/cloud/cloud-wiring.service.ts`
- `server/modules/cloud/connector-client.http.ts`
- `server/modules/cloud/connector-client.service.ts`
- `server/modules/cloud/device-flow.service.ts`
- `server/modules/cloud/heartbeat.service.ts`
- `server/modules/cloud/remote-access.service.ts`
- `server/modules/cloud/remote-access.session.ts`
- `server/modules/cloud/remote-access.types.ts`
- `server/modules/cloud/cloudflared/cloudflared-binary.service.ts`
- `server/modules/cloud/cloudflared/cloudflared-disconnect.service.ts`
- `server/modules/cloud/cloudflared/cloudflared-installer.service.ts`
- `server/modules/cloud/cloudflared/cloudflared-manager.service.ts`
- `server/modules/cloud/cloudflared/cloud-lifecycle.service.ts`
- `server/modules/cloud/contract/cloud-credentials.store.ts`
- `server/modules/cloud/contract/connector-contract.types.ts`
- `server/modules/cloud/tests/cloud-lifecycle.test.ts`
- `server/modules/cloud/tests/cloudflared-binary.test.ts`
- `server/modules/cloud/tests/cloudflared-installer.test.ts`
- `server/modules/cloud/tests/cloudflared-manager.test.ts`
- `server/modules/cloud/tests/connector-client.test.ts`
- `server/modules/cloud/tests/heartbeat.test.ts`
- `server/modules/cloud/tests/remote-access-config.test.ts`
- `server/modules/cloud/tests/remote-access-lifecycle.test.ts`
- `server/modules/cloud/tests/remote-access.routes.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-modules-cloud-all-four-thresh.md`

## Evidence

Disposition: FIXED. The split the finding asked for is implemented in commit `abcef716f` (branch `task/gap-routine-architecture-analysis-god-package-server-modules-cloud-all-four-thresh`).

### Implementation
- `cloudflared/`: `cloudflared-binary.service.ts`, `cloudflared-disconnect.service.ts`, `cloudflared-installer.service.ts`, `cloudflared-manager.service.ts`, `cloud-lifecycle.service.ts`.
- `contract/`: `cloud-credentials.store.ts`, `connector-contract.types.ts` — moved first so `cloud-lifecycle` imports a sibling leaf (`cloudflared -> contract`) instead of pointing back at the parent package.
- Every importer updated (`server/modules/cloud/index.ts`, the root services, `server/cloud-wiring.ts`, and the nine cloud test files).
- Directory edges are one-way only: root -> {cloudflared, contract}, cloudflared -> contract; contract imports nothing else inside the package. No child imports the root back.

### AC1 — the finding was re-checked and disposed
- archguard re-run on this worktree (`analyze --lang typescript --sources server`, work dir `/tmp/ag-cloud-split`), then `query --cycles --output-scope package`: `{"granularity":"package","evaluated":true,"cycles":[],"maxScc":1}` — 0 package cycles (the requirement in the Requested action).
- archguard `query --package-stats` after the split: `modules/cloud` fileCount **23 -> 16**, entityCount **52 -> 38** (both below the tooManyFiles=20 / tooManyEntities=50 floors); `modules/cloud/cloudflared` 5 files / 9 entities; `modules/cloud/contract` 2 files / 5 entities. No package in the tree still clears both volume floors at the old root reading.
- The repo's own directory-SCC instrument (same notion as archguard package cycles) reads `files=974 staticEdges=3986 dynamicEdges=8 sccs=[]` and `[ac394] nodes=139 unresolvedInternal=18 nonLiteralDynamic=2` (budget 19/2) — the split added no cycle.
- Both new subpackages are registered in `server-import-cycle-budget.{test.ts,baseline.json}` (MANIFEST_PIN + `directoryManifest`, `nodeCount` 136 -> 138) and in `cloudpit-goal-exit-gate.{test.ts,baseline.json}` (`GATE_DIRECTORY_PIN` + `moduleDirectories`) in the same reviewed change, per the recorded-change contract.

### AC2 — the disposition is verifiable (not "noted")
Commands actually run in this worktree:
- `npm run typecheck` -> exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/cloudpit-goal-exit-gate.test.ts server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts` -> 32 pass / 0 fail.
- `npx tsx --tsconfig server/tsconfig.json --test --test-concurrency=1 server/modules/cloud/tests/*.test.ts server/modules/cli/tests/connector*.test.ts` -> 107 pass / 0 fail (the same set with default concurrency reds one connector-client mock-port case; rerunning that file alone passes 13/13 — a parallel mock-server port flake, not a code regression).

### DoD — real readings, probe did not run the fix
- The probe only filed the task; the split, baseline registration and verification were performed by this dispatched worker.
- Before/after readings are recorded above (archguard package-stats and the directory-SCC line), not merely asserted.

## ADR-007 暗轴记录
- L_G server-import-cycle-budget: cycles=0 (files=974, staticEdges=3986, dynamicEdges=8, sccs=[])
- L_D phase-declare: ratio=0.000 (docLines=0, codeLines=155, verdict=PASS)
