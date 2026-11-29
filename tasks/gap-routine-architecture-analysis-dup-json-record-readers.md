---
id: gap-routine-architecture-analysis-dup-json-record-readers
title: "architecture-analysis: Three byte-identical JSON.parse →
  object-non-array → Record<string,unknown>|null readers across three server
  modules (archgroup hash dae9eb58, 79 tokens/20 s"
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
Three byte-identical JSON.parse → object-non-array → Record<string,unknown>|null readers across three server modules (archgroup hash dae9eb58, 79 tokens/20 savable lines); the done task dup-settings-source-factory-pair explicitly left this 79-token group out of scope, so it is still unaddressed.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795520909231` · ts `2026-11-24T11:48:29.231Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`parseDeployDocument`、`parseFleetJsonObject`、`readJsonRecord`
- 涉及文件：
- `server/modules/observation/producers/project-truth.producer.ts:149`
- `server/modules/quay/cli/quay-fleet-cli.ts:120`
- `server/modules/quay/fleet/quay-fleet-liveness.service.ts:132`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Hoist one parseJsonObjectRecord(text) into an existing shared util (e.g. server/shared/utils) and import it from all three producers.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-24T11:48:29.231Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-json-record-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795520909231`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 处置结论
`parseJsonObjectRecord(text: string): Record<string, unknown> | null` 落在 `server/shared/utils/serialization.ts`（复用 `isRecord` 谓词），三个 producer 全部改为导入它：
- `server/modules/observation/producers/project-truth.producer.ts` 删除本地 `parseDeployDocument`，调用点改为 `parseJsonObjectRecord`；
- `server/modules/quay/cli/quay-fleet-cli.ts` 的 `parseFleetJsonObject` 保留名字、正文改为共享函数的别名（5 个消费者无需改动）；
- `server/modules/quay/fleet/quay-fleet-liveness.service.ts` 删除本地 `readJsonRecord`，调用点改为 `parseJsonObjectRecord`。

验证读数：`server/shared/tests/shared-utils-helpers.test.ts` 新增 parseJsonObjectRecord 的 9 臂读数（对象接受；数组/null/字符串/数字/布尔/非法 JSON/空串拒绝），与既有 AC3 的 `parseFleetJsonObject` 读数同形；`shared-utils-helpers.test.ts` + `quay-fleet-cli.test.ts` + `project-truth.test.ts` 26 passed / 0 failed；`tsc --noEmit -p server/tsconfig.json` exit 0；`server-import-cycle-budget.test.ts` + `architecture-ratchet.test.ts` 20 passed（目录级 sccs=[] 未变）。

## Touches
- `server/modules/observation/producers/project-truth.producer.ts`
- `server/modules/quay/cli/quay-fleet-cli.ts`
- `server/modules/quay/fleet/quay-fleet-liveness.service.ts`
- `server/shared/utils/serialization.ts`
- `server/shared/tests/shared-utils-helpers.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-json-record-readers.md`

## ADR-007 暗轴
该轴仍暗,理由:本任务只把三个重复的 JSON 对象解析器收敛到 shared 工具并补单测,不改 goal 判据、文档面或模块依赖图,L_D/L_G 没有本任务可归因的仓库级读数。

## Blocker

**2026-11-29T13:34:28.528Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: suite 证书 — suite_head..tip 恰为本任务的单个 flip-done 提交（身份判定：仅 M tasks/gap-routine-architecture-analysis-dup-json-record-readers.md）⇒ 判惰性，⛔ 未调分类器
fan-in-ff-merge: FF FAILED — ! [rejected]            task/gap-routine-architecture-analysis-dup-json-record-readers -> develop (non-fast-forward); not a fast-forward. Retry record written (attempt 1). Return to 无锁段 step 1 (merge develop again — 必须 merge 不得 rebase, AC75), re-judge the delta (step 2) and re-run.
fan-in-ff-merge: measure ff_only_locked=false
- run_id：wk-prod-anchor
- session_id：6327447b-902d-45c2-b9dc-5c4ec5b69ffa
