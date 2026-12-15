---
id: gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters
title: "architecture-analysis: Fresh scope bcc56acf:
  modules/providers/list/agy/host = 12 direct files / 53 entities (just over the
  50 floor) / fanIn 15 / fanOut 144, tripping all three th"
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
Fresh scope bcc56acf: modules/providers/list/agy/host = 12 direct files / 53 entities (just over the 50 floor) / fanIn 15 / fanOut 144, tripping all three thresholds; the internal graph is two one-way clusters — resident-state+resident-launch are the hub (5 dependents each), turn-failure/turn-model-resolution/turn-settings/host-model-mode/host-update-router import them but are never imported back, and turn-settings imports permission-modes (so that leaf must travel with it).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-agy-host-resident-turn-clusters`
- 观测符号：`AgyHostDriver`、`AgyHostUpdateRouter`、`AgyResidentSession`、`applyAgyTurnSettings`
- 涉及文件：
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:131`
- `server/modules/providers/list/agy/host/agy-host-update-router.ts:81`
- `server/modules/providers/list/agy/host/agy-resident-state.ts:1`
- `server/modules/providers/list/agy/host/agy-turn-settings.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract host/resident/ (agy-resident-state.ts, agy-resident-launch.ts) and host/turn/ (agy-turn-*.ts, agy-host-model-mode.ts, agy-host-update-router.ts, agy-permission-modes.ts) as leaves, leaving host-driver/edit-fork/builtin-models/profile-catalog at the root; AC: no child imports the host root, host direct fileCount<10, and package SCC count stays 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-agy-host-resident-turn-clusters` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## Disposition

复核：archguard（server scope，`--no-cache` 全新 work-dir，修复前树）逐字复现了 finding 的 size 读数：
`modules/providers/list/agy/host` files=12 / entities=53；`query --cycles` 为 "No dependency cycles detected"（cycles=0）。

处置（已修掉，不是「已注意到」）：
- `resident/` leaf：`agy-resident-state.ts`、`agy-resident-launch.ts`
- `turn/` leaf：`agy-turn-failure.ts`、`agy-turn-model-resolution.ts`、`agy-turn-settings.ts`、`agy-host-model-mode.ts`、`agy-host-update-router.ts`、`agy-permission-modes.ts`
- `catalog/` leaf：`agy-profile-catalog.ts`、`agy-builtin-models.ts`
- host 根只保留 `agy-host-driver.provider.ts` + `agy-edit-fork.service.ts`（2 direct files / 3 entities；原 12 / 53）

与 Requested action 的必要偏离：requested action 想把这 2 个 catalog 模块留在 root，但 `resident/agy-resident-launch.ts`
从 `agy-profile-catalog` 读取 4 个符号、从 `agy-builtin-models` 读取 2 个符号；留在 root 就是 child → root 回边，
既违反本任务自己的 AC「no child imports the host root」，也会闭合出 host ↔ resident 目录 SCC。因此把这两个模块下沉到
最低层 `catalog/` leaf（root → catalog、resident → catalog 单向），root 仍有 2 个直接文件（<10）。

读数（同一仪器，before → after）：
- archguard package stats（server scope）：host 12 files / 53 entities → 2 files / 3 entities；resident 2 / 22；turn 6 / 18；catalog 2 / 10（全部子包均 <50 entities floor）
- archguard `query --cycles`：cycles=0 → cycles=0（包级 SCC 数保持 0）
- AC-394 server-import-cycle-budget：`files=940 staticEdges=3840 dynamicEdges=7 sccs=[]`，`nodes=133`；`host/{resident,turn,catalog}` 已在 MANIFEST_PIN 与 baseline directoryManifest/nodeCount（130 → 133）同批登记
- 无 child → root 回边：host → {resident,turn,catalog}、turn → resident、resident → catalog、catalog → acp
- 受影响的 shipping import（agy.provider、agy-models.provider、agy-profile-model-catalog、agy-model-repair.service、provider-capabilities.service、agy-private-store-fork）与 13 个测试文件的说明符已随搬移更新；catalog 的源码扫描判据（`agy-builtin-models.test.ts` 的 CONSTANT_PATH）同步改到新路径

残余（如实）：fanIn/fanOut 是 entity-relation 口径，拆目录只会把包内关系变成跨包关系，不会降低总耦合，故没有声称 relation 阈值转绿；
size 维度（fileCount/entityCount）与 SCC 维度是本任务的可核交付。

ADR-007 暗轴记录：
- L_G server-import-cycle-budget: cycles=0 nodes=133 files=940 staticEdges=3840 dynamicEdges=7
- L_G archguard: cycles=0 (scope=server, host fileCount=2, host entityCount=3)

证据（本 worktree 实跑）：
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → 16/16 pass，`sccs=[]`
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts` → 3/3 pass
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9/9 pass（line-budget census 三处已按原读数重键，totalLines 313994 不变）
- `npm run typecheck` → exit 0（root / server / scripts 三段）
- 受影响 provider 测试 35/35 与 57/57 pass（catalog/builtin 表、model routing/repair、permission modes、resident ACP、routes）
- provider test LOC 棘轮（`provider-runtime-contract.test.ts`）：合并树实测 107,452，按该文件既有 RECORDED CHANGE 约定重钉 107,451 → 107,452（+1，来自 `agy-builtin-models.test.ts` 的 `'catalog'` 路径段）；单跑该判据 pass
- `npx oxlint server/ src/ scripts/` → 仅既有 warning，无 error

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-agy-host-resident-turn-clusters`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `scripts/contraction-candidates/dead-exports-baseline.json`
- `server/modules/providers/agy/agy-profile-model-catalog.ts`
- `server/modules/providers/agy/index.ts`
- `server/modules/providers/list/agy/agy-models.provider.ts`
- `server/modules/providers/list/agy/agy.provider.ts`
- `server/modules/providers/list/agy/host/agy-edit-fork.service.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/agy/host/catalog/agy-builtin-models.ts`
- `server/modules/providers/list/agy/host/catalog/agy-profile-catalog.ts`
- `server/modules/providers/list/agy/host/resident/agy-resident-launch.ts`
- `server/modules/providers/list/agy/host/resident/agy-resident-state.ts`
- `server/modules/providers/list/agy/host/turn/agy-host-model-mode.ts`
- `server/modules/providers/list/agy/host/turn/agy-host-update-router.ts`
- `server/modules/providers/list/agy/host/turn/agy-permission-modes.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-failure.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-model-resolution.ts`
- `server/modules/providers/list/agy/host/turn/agy-turn-settings.ts`
- `server/modules/providers/list/agy/sessions/agy-private-store-fork.ts`
- `server/modules/providers/services/agy-model-repair.service.ts`
- `server/modules/providers/services/provider-capabilities.service.ts`
- `server/modules/providers/tests/agy-builtin-models.test.ts`
- `server/modules/providers/tests/agy-cross-profile-restore-evidence.test.ts`
- `server/modules/providers/tests/agy-custom-endpoint.test.ts`
- `server/modules/providers/tests/agy-direct-edit-send.test.ts`
- `server/modules/providers/tests/agy-model-catalog-refresh.test.ts`
- `server/modules/providers/tests/agy-model-catalog.test.ts`
- `server/modules/providers/tests/agy-model-repair.test.ts`
- `server/modules/providers/tests/agy-permission-mode.test.ts`
- `server/modules/providers/tests/agy-profile-launch-restore.test.ts`
- `server/modules/providers/tests/agy-resident-acp.test.ts`
- `server/modules/providers/tests/agy-route-fallback.test.ts`
- `server/modules/providers/tests/agy-turn-model-advertisement.test.ts`
- `server/modules/providers/tests/provider-runtime-contract.test.ts`
- `server/modules/providers/tests/provider.routes.test.ts`
- `server/modules/settings/agy-custom-endpoint.store.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters.md`

## Blocker

**2026-12-15T19:35:00.000Z — worker 未落地（exited-not-landed，外部阻塞：主检出脏树属于活跃会话）**

- 本轮复核（合并 develop 后的 worktree，HEAD 80ded8c80）：host 根仍为 2 个直接文件（agy-host-driver.provider.ts、agy-edit-fork.service.ts），resident/turn/catalog 三个 leaf 目录存在，无 child → root 回边；`server-import-cycle-budget` 16/16、`cloudpit-goal-exit-gate` 3/3、`architecture-ratchet` 9/9 全部 pass，读数 `files=940 staticEdges=3840 dynamicEdges=7 sccs=[]`、`nodes=133` 与 Evidence 一致。anti-drift：41 actual files 全部在 Touches 内（OK）。verify-run：no-scoped-command-declared / not-evaluated（本任务无常规 scoped gate）。
- 阻塞（与实现无关）：主检出 /data/home/yale/work/claudecodeui 仍有 13 个未提交路径（11 个 ` M` + 2 个 `??`，即下一条 Blocker 列出的同一批）。来源已定位为**活跃用户会话** `85475b06-ec5e-4a6d-89fe-c95d0d7f6842`（ListAgents 名「agy 会话 c5bc4998 的进展 [5cc22c]」）留在主检出的未提交 WIP；该会话本轮最后写入 `server/modules/quay/task-history-generation.model.ts`（03:14:57 +0800），03:20 后转 idle。任何 commit/stash 都不包含这些改动，故 worker 不得代为 stash/commit/checkout（见 shared-lessons `fan-in-ff-clean-check-tracked-modifications-need-owner`）。
- 已执行的解阻尝试：03:12 / 03:15（+0800）两次经 SendMessage 通知该所有者会话；03:16–03:33 两次有界等待主检出变干净，均仍有 13 个路径。
- 解除顺序：① 所有者会话提交或 stash 这 13 个路径；② 主检出 `git status --porcelain` 为空；③ 把本任务拉回 `ready` 重派（实现与 AC 已就绪，无需重写；worktree 分支已包含 develop，可直接 fan-in）。

**2026-12-15T18:34:33.238Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M scripts/task-history-provider.mjs
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/inference-types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-protocols.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/inference-settings.test.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/llm-client.test.ts
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
fan-in-ff-merge:    M src/modules/quay/TaskHistoryReport.tsx
fan-in-ff-merge:    M src/modules/quay/tests/taskHistoryReport.test.tsx
fan-in-ff-merge:   ?? shared/task-history/extract-json.js
fan-in-ff-merge:   ?? shared/task-history/response-shapes.js
- run_id：wk-prod-anchor
- session_id：79c430f6-27f6-493b-a843-c13b18202c31
