---
id: gap-routine-architecture-analysis-god-package-provider-claude-50-entities
title: "architecture-analysis: scope bcc56acf: 19 files / 50 entities / 9,726
  lines, fanIn 6 fanOut 366 (highFanIn/highFanOut/tooManyEntities);
  claude-runtime 2,141, claude-sessions 1,838 "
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
scope bcc56acf: 19 files / 50 entities / 9,726 lines, fanIn 6 fanOut 366 (highFanIn/highFanOut/tooManyEntities); claude-runtime 2,141, claude-sessions 1,838 and claude-host-driver 1,687 are distinct facets re-exported through server/modules/providers/index.ts

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797092555516` · ts `2026-12-12T16:22:35.516Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-provider-claude-50-entities`
- 观测符号：`claudeQueryFactory`、`TOOLS_REQUIRING_INTERACTION`、`resolveToolApproval`、`readSessionTurn`、`mapCliOptionsToSDK`
- 涉及文件：
- `server/modules/providers/list/claude/claude-runtime.provider.ts:183`
- `server/modules/providers/list/claude/claude-sessions.provider.ts:1`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:1`
- `server/modules/providers/index.ts:177`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Follow the existing lifecycle/ and transcript/ precedent: regroup runtime/sessions/host-driver facets into claude/{runtime,sessions,host-driver}/ subpackages, re-point providers/index.ts re-exports, and split the three >1.5k-line files as part of the move (their oversizeFiles baseline entries are path-keyed, so reduce line counts before/while relocating).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-provider-claude-50-entities` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-12T16:22:35.516Z

## Result
处置结论：**已修复**（不是「已有机制在管」）。

- `claude-runtime.provider.ts`（2141 行）拆入 `claude/runtime/`：`state.ts`、`approvals.ts`、`query-options.ts`、`stream-blocks.ts`、`activity.ts`、`token-budget.ts`、`background-work.ts`、`query.ts`，并把 `claude-models.provider.ts` 一并移入；每个模块 < 800 行。
- `claude-sessions.provider.ts`（1838 行）拆入 `claude/sessions/`：`transcript.ts`、`history.ts`、`constants.ts`、`claude-sessions.provider.ts`，并把 `claude-token-usage.provider.ts` 一并移入；每个模块 < 800 行。
- `claude-host-driver.provider.ts`（1687 行）拆入 `claude/host-driver/`：`host-types.ts`、`process-factory.ts`、`claude-host-driver.provider.ts`，并把 `claude-per-run-host-driver.provider.ts`、`claude-resident-lifecycle-outcome-handlers.ts` 一并移入。类文件从 1687 行降到 1193 行（类型/工厂/再导出拆出后仍 >800，故按「被搬文件」规则把 oversize 基线重键到新路径并取更低读数 1193，旧基线 5896、旧实测 1687）。
- 每个旧路径保留 9–10 行的 compatibility barrel（`export *`），因此所有既有消费方（providers barrel、criteria、composition root）的拼写不变；`providers/index.ts` 的 Claude 再导出改指子包 barrel。
- `host-driver ↔ claude-resident-lifecycle-outcome-handlers` 的文件级 SCC 已断开：handlers 改为从 `lifecycle/resident-ledger-runtime.ts` / `lifecycle/resident-host.types.ts` 读取两个类型，不再 import driver。
- 目录边方向：root → {runtime, sessions, host-driver}；host-driver → {runtime, lifecycle, transcript}；sessions → lifecycle。没有子包回指 root，目录图保持无环。
- 棘轮重键：`architecture-ratchet.baseline.json` 删除 4 个旧 oversize 键、写入 2 个新键（1193 / 1254），删除 3 个旧 moduleMutableState 键、写入 2 个新键（host-types 1 / approvals 1）。三个新目录按录制变更契约同时加入 `server-import-cycle-budget` 的 `MANIFEST_PIN`+JSON 与 `cloudpit-goal-exit-gate` 的 `GATE_DIRECTORY_PIN`+JSON。
- 路径敏感判据同步：`resident-run-is-turn-single-reader` 的 `DRIVER_REL`、`claude-host-per-run` 的 `DRIVER_PATH`、`resident-ledger-leaf-module` 的 `DRIVER_REL` 与 ledger barrel 的 9 条 `// consumer:` 注释改到新 driver 路径。

## ADR-007 dark-axis record
- L_G archguard: rootFiles=19 rootEntities=7 packageCycles=0 (before rootFiles=19 rootEntities=50)
- L_D archguard: fileSccs=0 nonTrivialFileSccs=0 (server-import-cycle-budget (j) green on the merged tree)

处置读数（同一仪器、同一 scope `server/modules/providers/list/claude`）：
- before（develop 树，archguard 0.1.45 `analyze --sources ... --format json --work-dir /tmp/ag-claude-before` + `query --package-stats`）：`(root) fileCount=19 entityCount=50`，`lifecycle 18/46`，`transcript 1/4`。
- after（本分支）：`(root) fileCount=19 entityCount=7`，`runtime 10/42`，`sessions 6/20`，`host-driver 6/5`，`lifecycle 18/46`，`transcript 1/4`。
- 触发 `tooManyEntities` 的 entityCount 已从 50 降到 7（默认阈值 50），root 的 fan-out 实体随之清空。

验证实跑：
- `npm run typecheck`（client + server + scripts）通过。
- `server/modules/providers/tests/claude-*.test.ts`：304 tests，301 pass，3 skipped，0 fail。
- `server/shared/tests/architecture-ratchet.test.ts`、`resident-run-is-turn-single-reader.test.ts`、`resident-legacy-path-ratchet.test.ts`、`bounded-approval-ledger.test.ts`、`server/modules/resident-ledger/tests/resident-ledger-leaf-module.test.ts`、`server/modules/session-hosts/tests/resident-ondemand-start-route.test.ts`：31 pass，0 fail。
- `server/shared/tests/server-import-cycle-budget.test.ts`：16 pass；`server/shared/tests/cloudpit-goal-exit-gate.test.ts`：3 pass；`server/shared/tests/architecture-ratchet.test.ts` + cycle + goal gate 合并重跑 25 pass。
- `claude-resident-addressable.test.ts` 单独重跑通过；它在全 providers 目录并发跑时的一次红是负载时序假红（同一 tree 单独运行绿，逻辑未改）。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-provider-claude-50-entities`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/index.ts`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-models.provider.ts`
- `server/modules/providers/list/claude/claude-per-run-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts`
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-sessions.provider.ts`
- `server/modules/providers/list/claude/claude-token-usage.provider.ts`
- `server/modules/providers/list/claude/runtime/activity.ts`
- `server/modules/providers/list/claude/runtime/approvals.ts`
- `server/modules/providers/list/claude/runtime/background-work.ts`
- `server/modules/providers/list/claude/runtime/claude-models.provider.ts`
- `server/modules/providers/list/claude/runtime/index.ts`
- `server/modules/providers/list/claude/runtime/query-options.ts`
- `server/modules/providers/list/claude/runtime/query.ts`
- `server/modules/providers/list/claude/runtime/state.ts`
- `server/modules/providers/list/claude/runtime/stream-blocks.ts`
- `server/modules/providers/list/claude/runtime/token-budget.ts`
- `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts`
- `server/modules/providers/list/claude/sessions/claude-token-usage.provider.ts`
- `server/modules/providers/list/claude/sessions/constants.ts`
- `server/modules/providers/list/claude/sessions/history.ts`
- `server/modules/providers/list/claude/sessions/index.ts`
- `server/modules/providers/list/claude/sessions/transcript.ts`
- `server/modules/providers/list/claude/host-driver/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/host-driver/claude-per-run-host-driver.provider.ts`
- `server/modules/providers/list/claude/host-driver/claude-resident-lifecycle-outcome-handlers.ts`
- `server/modules/providers/list/claude/host-driver/host-types.ts`
- `server/modules/providers/list/claude/host-driver/process-factory.ts`
- `server/modules/providers/list/claude/host-driver/index.ts`
- `server/modules/providers/tests/claude-host-per-run.test.ts`
- `server/modules/resident-ledger/index.ts`
- `server/modules/resident-ledger/tests/resident-ledger-leaf-module.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/resident-run-is-turn-single-reader.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-provider-claude-50-entities.md`

## Blocker

**2026-12-12T17:00:32.594Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/architecture-ratchet.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/architecture-ratchet.baseline.json
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：db731059-5b9a-43fe-b3ea-9203a70bc6bd
