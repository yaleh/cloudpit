---
id: gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth
title: "architecture-analysis: modules/quay is 21 direct files / 50 entities (52
  recursive files, 367 entities, 13,777 lines, fanIn 14 / fanOut 116) — the
  2026-11-09 split left 10 files / "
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
modules/quay is 21 direct files / 50 entities (52 recursive files, 367 entities, 13,777 lines, fanIn 14 / fanOut 116) — the 2026-11-09 split left 10 files / 12 entities with AC fileCount<=20, and the 8-file task-history-report.* family plus the 4-file task-history-generation.* family regrew the package root past it.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797472660140` · ts `2026-12-17T01:57:40.140Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-server-quay-task-history-regrowth`
- 观测符号：`createTaskHistoryReportService`、`createTaskHistoryRefreshService`、`TaskHistoryGenerationResult`、`quayService`
- 涉及文件：
- `server/modules/quay/task-history-report.service.ts:65`
- `server/modules/quay/task-history-report.refresh.service.ts:108`
- `server/modules/quay/task-history-generation.service.ts:36`
- `server/modules/quay/quay.module.ts:137`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract task-history-report.* and task-history-generation.* into a sibling package server/modules/quay-history/ (a real extraction, not a quay/ subdir move, so the anti-relocation ratchet stays honest); AC: archguard package-stats reports modules/quay fileCount<20 and entityCount<50, package-level cycles stay 0, and quay server tests + tsc --noEmit -p server/tsconfig.json are green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-server-quay-task-history-regrowth` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-17T01:57:40.140Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-quay-task-history-regrowth`（routine `architecture-analysis`，runId `architecture-analysis-1797472660140`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence

**处置：真实拆包（不是 quay/ 子目录搬迁）。** 11 个 `task-history-report.*` / `task-history-generation.*` 文件逐字 `git mv` 进兄弟包 `server/modules/quay-history/` 并加 `index.ts` barrel；三个测试文件随包迁到 `server/modules/quay-history/tests/`。包内相对 import 全部保持在同目录，quay 侧只有 `modules/quay -> modules/quay-history` 的单向 import，无回指。

**archguard package-stats（worktree 内 fresh `archguard analyze`，scope `server`）：**

```
modules/quay          fileCount=10  entityCount=14
modules/quay-history  fileCount=12  entityCount=36
```

AC 要求 `modules/quay` fileCount<20 且 entityCount<50 —— 10 / 14 双满足（原 finding 读数 21 / 50）。

**L_G / L_D 读数：**

- L_G archguard: cycles=0
- L_D archguard: quay_fileCount=10 quay_entityCount=14

**回归：**

- `archguard query --cycles` → `[]`
- `server-import-cycle-budget.test.ts` → 16/16 pass；`modules/quay-history` 登记进 `MANIFEST_PIN` / `directoryManifest` / `nodeCount` 134->135
- `architecture-ratchet.test.ts` → 9/9；`architecture-ratchet-pin-freshness.test.ts` + `architecture-ratchet-instrument-repair.test.ts` → 10/10；lineBudget census 重键（`server/modules/quay/task-history-generation.model.ts` 278 -> `server/modules/quay-history/task-history-generation.model.ts` 278），totalLines 仍 314310
- `server/modules/quay{,-history}/tests/*.test.ts` → 252 tests / 251 pass / 0 fail / 1 skipped
- `npm run typecheck`（src + server + scripts）→ rc=0

**2026-12-17 续做（上轮 suite red 的真实根因修复）：**

上轮 fan-in 全量 suite 的 `added` 红集只有两项真正由本任务引入，均已修复并单测验证：

1. `server/shared/tests/cloudpit-goal-exit-gate.test.ts` — 新模块目录 `modules/quay-history` 未登记：同一次评审改动里同时写入 `GATE_DIRECTORY_PIN` 与 `cloudpit-goal-exit-gate.baseline.json.moduleDirectories`（含 RECORDED CHANGE note）。实测：`[ac455] directory arm: measured=136 frozen=137 cycleManifest=135 extra=[]`、`pin=137 baselineOutsidePin=[]`、3/3 pass。
2. `server/shared/tests/quay-test-script.test.ts` AC7 — 搬走的两个测试文件仍以旧路径留在 `scripts/suite-duration-baseline.tsv`，导致 `baseline covers 579/645 collected files (< 90%)`；把 `task-history-report.refresh.test.ts`（1183 ms）与 `task-history-generation.test.ts`（1077 ms）两行重键到 `modules/quay-history/tests/` 新路径。实测 AC7 pass（覆盖回到 ≥90%）。

其余红集（fleet-cli-contracts 找不到 quay-fleet、session-filter-realdata 缺 auth.db、voice-realtime 缺 journal dir、session-rename-writeback 临时路径、session-synchronizer-exclusions）在本 worktree 单跑 `session-synchronizer-exclusions` 为 pass：均为 suite 沙箱环境差异（消息里含每次 run 不同的 `/tmp/quay-suite-*` 路径），A/B 归为 `changed` 而非 `added`，非本任务 delta 引入。

## Touches
- `server/modules/quay-history/index.ts` (new)
- `server/modules/quay-history/task-history-generation.model.ts` (new)
- `server/modules/quay-history/task-history-generation.service.ts` (new)
- `server/modules/quay-history/task-history-generation.settings.ts` (new)
- `server/modules/quay-history/task-history-report.json.ts` (new)
- `server/modules/quay-history/task-history-report.projection.ts` (new)
- `server/modules/quay-history/task-history-report.refresh.lock.ts` (new)
- `server/modules/quay-history/task-history-report.refresh.service.ts` (new)
- `server/modules/quay-history/task-history-report.routes.ts` (new)
- `server/modules/quay-history/task-history-report.service.ts` (new)
- `server/modules/quay-history/task-history-report.store.ts` (new)
- `server/modules/quay-history/task-history-report.types.ts` (new)
- `server/modules/quay-history/tests/task-history-generation.test.ts` (new)
- `server/modules/quay-history/tests/task-history-report.test.ts` (new)
- `server/modules/quay-history/tests/task-history-report.refresh.test.ts` (new)
- `server/modules/quay/index.ts`
- `server/modules/quay/quay.routes.ts`
- `scripts/task-history-generate.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `scripts/suite-duration-baseline.tsv`
- `tasks/gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth.md`

## Blocker

**2026-12-17T02:49:40.298Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapro-xR57hX/quay-run-mfigapro/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/quay-test-script.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/shared/tests/quay-test-script.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：059a1d26-b92a-4ae1-8efa-333b080354f0
