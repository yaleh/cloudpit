---
id: gap-routine-architecture-analysis-server-shared-god-package-e6356e07
title: "architecture-analysis: 20 direct .ts files (archguard tooManyFiles floor
  is fileCount>=20) with 1,561 inbound cross-package relations and only 7
  outbound - a catch-all directory ev"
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
20 direct .ts files (archguard tooManyFiles floor is fileCount>=20) with 1,561 inbound cross-package relations and only 7 outbound - a catch-all directory every server module reaches into.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`residentRunIsTurn`、`createLogRing`、`applyRedactionRules`、`createSettingsBlockSource`
- 涉及文件：
- `server/shared/index.ts:1`
- `server/shared/types.ts:1`
- `server/shared/utils.ts:27`
- `server/shared/log-ring.ts:193`
- `server/shared/redaction.ts:25`
- `server/shared/settings/settings-file.ts:578`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split into server/shared/types (type vocabulary), server/shared/logging (log-ring + redaction) and server/shared/settings (settings-file + data-root + plugin-scope), keeping index.ts as the only barrel; AC: direct .ts file count under server/shared <= 19.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## 处置结论

复核：`server/shared` 在立案时确实有 20 个直属 `.ts` 文件，正好触到 archguard `tooManyFiles` 的 floor（`fileCount >= 20`）。`server/shared/types`、`server/shared/settings`、`server/shared/utils`、`server/shared/data` 等子包在前序拆包任务中已经存在；唯一尚未落到子包的是日志关注点（`log-ring.ts` + `redaction.ts`）。

处置（已修掉）：把 `log-ring.ts` 与 `redaction.ts` 迁入新的叶子子包 `server/shared/logging/`，并新增 `server/shared/logging/index.ts` 作为该子包唯一的 barrel。直属 `.ts` 文件数 **20 → 18**，低于 floor 19。`log-ring.ts` 只 import 同目录的 `redaction.ts`，所以新目录没有跨目录出边（叶子），目录图保持无环，未新增 SCC；消费者（`server/index.ts`、`modules/diagnostics`）改为从 `@/shared/logging/index.js` 取同一批符号。

## 验证记录

- 直属 `.ts` 文件数：`ls -1 server/shared/*.ts | wc -l` = **18**（立案时 20，AC 要求 <= 19）
- AC-394 目录/文件 import-cycle budget：`server/shared/tests/server-import-cycle-budget.test.ts` **14/14 pass**；`directoryManifest`/`nodeCount` 109 → 110，`sccs=[]`，无 cycle group 变化
- GOAL-053 exit gate 目录臂：`server/shared/tests/cloudpit-goal-exit-gate.test.ts` **3/3 pass**；`measured=109 frozen=110 pin=110 extra=[]`
- architecture ratchet：`server/shared/tests/architecture-ratchet.test.ts` **6/6 pass**（五维均不升）
- 行为回归：`server/shared/tests/log-ring.test.ts` **9/9 pass**；`server/modules/diagnostics/tests/diagnostics-log-redaction.test.ts` + `diagnostics-logs.test.ts` **10/10 pass**
- 类型：`npm run typecheck` 通过（client + server + scripts 三份 tsc）

## ADR-007 dark-axis record
- L_G archguard: cycles=0 directory_nodes=110 new_directories_leaf=1

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `server-shared-god-package`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/shared/index.ts`
- `server/shared/types.ts`
- `server/shared/utils.ts`
- `server/shared/log-ring.ts` (moved to server/shared/logging/log-ring.ts)
- `server/shared/redaction.ts` (moved to server/shared/logging/redaction.ts)
- `server/shared/logging/index.ts` (new)
- `server/shared/logging/log-ring.ts`
- `server/shared/logging/redaction.ts`
- `server/shared/settings/settings-file.ts`
- `server/index.ts`
- `server/modules/diagnostics/diagnostics-logs.ts`
- `server/modules/diagnostics/diagnostics.module.ts`
- `server/modules/diagnostics/diagnostics.service.ts`
- `server/modules/diagnostics/tests/diagnostics-log-redaction.test.ts`
- `server/modules/diagnostics/tests/diagnostics-logs.test.ts`
- `server/shared/tests/log-ring.test.ts`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `tasks/gap-routine-architecture-analysis-server-shared-god-package-e6356e07.md`
