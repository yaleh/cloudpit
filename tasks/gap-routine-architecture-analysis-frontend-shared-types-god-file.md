---
id: gap-routine-architecture-analysis-frontend-shared-types-god-file
title: "architecture-analysis: src/shared/types.ts is a 5,043-line file with 363
  exported declarations, inside a 13-file src/shared package carrying 1,171
  inbound cross-package relations ("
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
src/shared/types.ts is a 5,043-line file with 363 exported declarations, inside a 13-file src/shared package carrying 1,171 inbound cross-package relations (1.7x the next-largest source file, server/index.ts at 2,980).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796471597855` · ts `2026-12-05T11:53:17.855Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`LLMProvider`、`ProviderModelOption`、`ProviderModelsDefinition`
- 涉及文件：
- `src/shared/types.ts:13`
- `src/shared/index.ts:1`
- kind：`god-file`
- verdict：`confirmed`

## Requested action
Split types.ts by domain into sibling leaf modules re-exported from one types barrel (no consumer churn); AC: no single file > 800 lines, export surface preserved, npm run typecheck + sharedLayerIsolation green, package fanIn recorded as residual (not claimed reduced).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-05T11:53:17.855Z

## 处置记录（2026-12-05，worker 实现）
实现提交 `38644aecb`（分支 `task/gap-routine-architecture-analysis-frontend-shared-types-god-file`）。

**拆分形状。** `src/shared/types.ts` 由 5,043 行声明文件变为 142 行 barrel（17 个域叶文件 + 1 个
`types/internals.ts`）。所有文件行数：最大 `types/quay.ts` 755 行，其次 `types/chatMessages.ts` 667、
`types/cockpitCards.ts` 519；barrel 142 行 —— 无单个文件 > 800。

- 叶文件：`providerModels` `projectsSessions` `quay` `uiFrames` `sessionActivity` `chatMessages`
  `sessionHosts` `chatComposer` `filesAndGit` `mcpPlugins` `workspace` `settings` `sidebar`
  `skillsTasks` `cockpitHub` `cockpitCards` `cockpitBrief`（均按原文件的分节边界切分）。
- 三个跨节私有类型（`ProjectSessionMeta`、`ProjectTaskmasterInfo`、`MessageKind`）在原文是
  **未 export** 的模块内类型；拆到不同叶子后需要跨文件引用，故放进 `types/internals.ts` 并 export，
  但 **barrel 不 re-export 它们**，公共导出面因此逐名不变。
- 依赖 `src/shared/replySuggestionsType` / `src/shared/diagnosticsType` 的两节
  （COMPOSER CHIP STRIP、REPLY SUGGESTIONS/DIAGNOSTICS re-export）留在 barrel 内：若搬进
  `types/` 叶子，叶子会 import 回 `src/shared` 目录节点，闭合 `src/shared ↔ src/shared/types`
  目录环（前端目录环棘轮钉死 0 个非平凡 SCC）。

**导出面记录。** 以 TypeScript AST 取原文顶层 `export` 声明 + `export type { … }` 名单：
拆分前 383 个公共名字，拆分后 barrel 可达公共名字 383 个，`missing=[]`、`extra=[]`。

**取证（在本 worktree 实跑）：**
- `npm run typecheck` → 三套 tsc（frontend / server / scripts）全绿。
- `npx vitest run src/shared/tests/` → 51 个文件 / 384 个用例全绿，含
  `sharedLayerIsolation.test.tsx`（barrel 可独立 import、feature stub 计数 0/1）、
  `cockpitCardTypeSync.test.ts`、`wireContractTypeSync.test.ts`。
- `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → AC1–AC5 全绿；同时把
  `architecture-ratchet.baseline.json.oversizeFiles["src/shared/types.ts"]`（5048）**删除**（只降不升）。
- `npx tsx --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 全绿：
  `(file) src/shared files=112 edges=194 sccs=[]`；目录 pin `CYCLE_GROUPS=[]`；全树仍只有原钉住的
  3 个 file SCC（`architecture/render` 9、`chat-voice/voice-realtime` 3、`architecture/layout/engine` 2），未新增。
- 路径型探针清扫：`cockpitCardTypeSync.test.ts` 的两条 false-form（`CockpitCardState` /
  `CockpitBriefStatus`）原先把 `src/shared/types.ts` 当文件读；改为已有的
  `findClientDeclaration(typeName)` 按名定位。其余测试（`wireContractTypeSync` 等）本来就按名在
  `src/**` 定位，无需改。

**archguard A/B（package fanIn，residual 记录，不声称下降）。** 同一 CLI（`@yalehwang/archguard`
0.1.45，`analyze -s src --lang typescript`，`--work-dir` 指到 `/tmp` 的干净目录）分别在 develop 主检出
与本 worktree 上量：
- develop：package entities=154 / dependency relations=604；`shared` fanIn=121、fanOut=1；cycles=[]。
- worktree：package entities=155 / dependency relations=605；`shared` fanIn=121（**不变**）、fanOut=2
  （barrel 现在依赖新 `shared/types` 包）；`shared/types` fileCount=18 / entityCount=0；cycles=[]。
- 结论：本拆分只在 `src/shared` 内部搬文件，外部 import 点未动，包级 fanIn 仍是 **121（residual）**；
  不声称 fanIn 下降。finding 里的 1,171 是 archguard 另一读数层级（实体级入边总数），本版本包图
  复现不出该值，故只记录本次同版本 A/B 的 121/121。

**ADR-007 暗轴记录。**
- L_G archguard: cycles=0

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `frontend-shared-types-god-file`（routine `architecture-analysis`，runId `architecture-analysis-1796471597855`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/shared/types.ts`
- `src/shared/types/providerModels.ts`
- `src/shared/types/projectsSessions.ts`
- `src/shared/types/quay.ts`
- `src/shared/types/uiFrames.ts`
- `src/shared/types/sessionActivity.ts`
- `src/shared/types/chatMessages.ts`
- `src/shared/types/sessionHosts.ts`
- `src/shared/types/chatComposer.ts`
- `src/shared/types/filesAndGit.ts`
- `src/shared/types/mcpPlugins.ts`
- `src/shared/types/workspace.ts`
- `src/shared/types/settings.ts`
- `src/shared/types/sidebar.ts`
- `src/shared/types/skillsTasks.ts`
- `src/shared/types/cockpitHub.ts`
- `src/shared/types/cockpitCards.ts`
- `src/shared/types/cockpitBrief.ts`
- `src/shared/types/internals.ts`
- `src/shared/index.ts`
- `src/shared/tests/cockpitCardTypeSync.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-frontend-shared-types-god-file.md`
