---
id: gap-routine-architecture-analysis-cycle-session-hosts-service-routes
title: "architecture-analysis: File-level SCC of 2: resident-host.service.ts
  type-imports HostDriverResolver/ResidentSessionStarter/SessionLifecycleReading
  from session-hosts.routes.ts (li"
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
File-level SCC of 2: resident-host.service.ts type-imports HostDriverResolver/ResidentSessionStarter/SessionLifecycleReading from session-hosts.routes.ts (lines 9-14) while session-hosts.routes.ts:44 imports startResidentHost/closeResidentHost back — a routes<->service inversion read only by the shrink-only FILE_SCC baseline and never filed as a task.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796039503861` · ts `2026-11-30T11:51:43.861Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`HostDriverResolver`、`ResidentSessionStarter`、`SessionLifecycleReading`、`startResidentHost`
- 涉及文件：
- `server/modules/session-hosts/resident-host.service.ts:9`
- `server/modules/session-hosts/session-hosts.routes.ts:44`
- kind：`cycle`
- verdict：`confirmed`

## Requested action
Extract the three types into a leaf session-hosts.contract.ts imported by both sides; AC: the 2-member component disappears from scanFileImportGraph(server).nonTrivialSccs while the rest stays a subset of SERVER_FILE_SCC_BASELINE.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-30T11:51:43.861Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cycle-session-hosts-service-routes`（routine `architecture-analysis`，runId `architecture-analysis-1796039503861`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
处置 = 修掉（Extract 到 leaf contract，非「已注意到」）。

- 新增 `server/modules/session-hosts/session-hosts.contract.ts`：把 `SessionLifecycleReading` / `HostDriverResolver` / `ResidentSessionStarter` 三个类型搬到该叶子模块（仅 import `@/shared/interfaces.js`、`@/shared/types.js`，不 import 本模块任何文件）。
- `resident-host.service.ts` 改为从 `./session-hosts.contract.js` 取这三个类型（不再 import `./session-hosts.routes.js`）；`session-hosts.routes.ts` 从 contract import 并 re-export，保留 `index.ts` / `resident-restore.service.ts` / 判据测试原有 import 路径。
- 结果：两文件之间只剩一条有向边 route → service，2 成员文件级 SCC 消失。

实测读数（同一条 `scanFileImportGraph(server)` 判据，`server/shared/tests/server-import-cycle-budget.test.ts` case (j)）：
- develop（before）：`files=702 resolvedEdges=2364 sccs=[15,8,3,2,2]`，其中 `file SCC[2] = session-hosts/resident-host.service.ts, session-hosts/session-hosts.routes.ts`
- worktree（after）：`files=703 resolvedEdges=2366 sccs=[15,8,3,2]`，2 成员组件不再出现；`cycleViolations(...) = []`（其余组件仍被 `SERVER_FILE_SCC_BASELINE` 包含，shrink-only 未上调基线）
- 目录级读数 + dynamic import 面：`files=703 staticEdges=2839 dynamicEdges=4 sccs=[]`

- L_G archguard: fileSccs=4 directorySccs=0 (develop before: fileSccs=5; session-hosts pair closed)

其他验证：
- `npx tsc --noEmit -p server/tsconfig.json` → exit 0
- `resident-host-service.test.ts` 5/5 pass
- `session-hosts-routes.test.ts` + `resident-restore.service.test.ts` + `resident-ondemand-start-route.test.ts` + `mcp-session-host-control.test.ts` 共 26/26 pass

## Touches
- `server/modules/session-hosts/session-hosts.contract.ts`
- `server/modules/session-hosts/resident-host.service.ts`
- `server/modules/session-hosts/session-hosts.routes.ts`
- `tasks/gap-routine-architecture-analysis-cycle-session-hosts-service-routes.md`
