---
id: gap-routine-architecture-analysis-cockpit-contract-behavior-mix
title: "architecture-analysis: modules/cockpit/contract is 13 files / 52
  entities (the only >=50-entity package across src, server and shared) with
  fanIn 112 / fanOut 123, and the 'contrac"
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
modules/cockpit/contract is 13 files / 52 entities (the only >=50-entity package across src, server and shared) with fanIn 112 / fanOut 123, and the 'contract' package also carries 4,516 lines of controller, descriptor and derivation behaviour led by the 1,703-line createCockpitCardController factory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`createCockpitCardController`、`cockpitCardsReading`、`cockpitColumnFrameFor`、`cockpitCardDescriptor`、`cockpitCardStateKey`
- 涉及文件：
- `src/modules/cockpit/contract/cockpitCardController.ts:876`
- `src/modules/cockpit/contract/cockpitColumnController.ts:79`
- `src/modules/cockpit/contract/cockpitCardDescriptors.ts:129`
- `src/modules/cockpit/contract/cockpitCardDerived.ts:83`
- kind：`god-package`
- verdict：`confirmed`

## 复核与处置
复核（2026-12-06，分支基 develop `75801c043`，archguard 0.1.45，`analyze -s src --lang typescript`，`query --package-stats 2 --output-scope package`）：finding 的读数属实 —— `modules/cockpit/contract` files=13 / entities=52，是 src/server/shared 三个扫描面里唯一 >=50 entities 的包（第二名 `modules/chat-transcript/utils/transcript` 49）。

处置：**修掉**。把 finding 点名的四个行为模块（`cockpitCardController`、`cockpitColumnController`、`cockpitCardDescriptors`、`cockpitCardDerived`）连同 `cockpitCardDuplicates`（同属卡片派生行为）搬进新的行为叶 `src/modules/cockpit/derive/`，`contract` 保留类型/常量/标签类模块（`cockpitView`、`cockpitFleetPort`、`cockpitCardFeedback`、`cockpitEntry`、`observationUri` 以及未点名的 intent/QR/start-conversation 助手）。`contract` 不 import `derive`，边只单向 `derive -> contract`（+ shared），因此目录/模块/文件级读面无新 SCC。旧导入路径 138 处全部改指新叶；`src/modules/cockpit/index.ts` 公共 barrel 的导出面不变。

复核读数（after，同口径）：
- `modules/cockpit/contract`: files=8, entities=20 —— 满足 AC 的 fileCount <= 8 / entityCount <= 30。
- `modules/cockpit/derive`: files=5, entities=32（低于 50，不再触发 god-package 阈值）。
- 全仓（src/server/shared）已无 >=50 entities 的包，最高为 49。
- `architecture-ratchet`：`cockpitCardController.ts` 的 oversizeFiles 基线条目按新路径 re-key（读数 1703 不变），baseline note 追加 RECORDED CHANGE 段落。
- cockpit vitest：`vitest run src/modules/cockpit` = 32 files / 571 tests 全绿。
- `frontend-import-cycle-budget`：目录 SCC = 0、模块 SCC = 0、整树文件 SCC = 3（与已提交 baseline 的 3 组逐一包含，无新组/新成员）、src/shared 文件 SCC = 0 —— `CYCLE_GROUPS` 与 committed JSON 均未改动。
- `npm run typecheck` 三套 tsconfig 全绿；`oxlint src/modules/cockpit server/shared/types/cockpit-cards.ts` 只有既存 warning，无 error。

## 架构读数（ADR-007）
- L_G cockpit-contract-split (archguard 0.1.45, outputScope=package, src): contract_files=8, contract_entities=20, derive_files=5, derive_entities=32
- L_G frontend-import-cycle-budget (src): directorySccs=0, moduleSccs=0, fileSccs=3, sharedFileSccs=0

## Requested action
Move the controller factories and card/column derivation into a behaviour leaf (cockpit/contract/controllers or cockpit/derive), leaving types, constants and labels in contract; AC: archguard reports contract fileCount <= 8 and entityCount <= 30, the cockpit vitest suite is green, and frontend-import-cycle-budget groups are unchanged.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cockpit-contract-behavior-mix`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/cockpit/contract/cockpitCardController.ts`
- `src/modules/cockpit/contract/cockpitColumnController.ts`
- `src/modules/cockpit/contract/cockpitCardDescriptors.ts`
- `src/modules/cockpit/contract/cockpitCardDerived.ts`
- `src/modules/cockpit/contract/cockpitCardDuplicates.ts`
- `src/modules/cockpit/derive/cockpitCardController.ts`
- `src/modules/cockpit/derive/cockpitColumnController.ts`
- `src/modules/cockpit/derive/cockpitCardDescriptors.ts`
- `src/modules/cockpit/derive/cockpitCardDerived.ts`
- `src/modules/cockpit/derive/cockpitCardDuplicates.ts`
- `src/modules/cockpit/cards/CockpitBriefView.tsx`
- `src/modules/cockpit/cards/CockpitCardConfirmBar.tsx`
- `src/modules/cockpit/cards/CockpitCardDetails.tsx`
- `src/modules/cockpit/cards/CockpitCardFacts.tsx`
- `src/modules/cockpit/cards/CockpitCardHeader.tsx`
- `src/modules/cockpit/cards/CockpitCardList.tsx`
- `src/modules/cockpit/cards/CockpitCardOptions.tsx`
- `src/modules/cockpit/cards/CockpitCard.tsx`
- `src/modules/cockpit/cards/CockpitCardViz.tsx`
- `src/modules/cockpit/hooks/useCockpitCards.ts`
- `src/modules/cockpit/hooks/useCockpitColumn.ts`
- `src/modules/cockpit/index.ts`
- `src/modules/cockpit/tests/CockpitBriefView.test.tsx`
- `src/modules/cockpit/tests/CockpitCardActionEntrySurfaces.test.tsx`
- `src/modules/cockpit/tests/cockpitCardController.test.ts`
- `src/modules/cockpit/tests/CockpitCardCreateSession.test.tsx`
- `src/modules/cockpit/tests/cockpitCardDerived.test.ts`
- `src/modules/cockpit/tests/cockpitCardDescriptors.test.ts`
- `src/modules/cockpit/tests/cockpitCardDetailsEditOption.test.tsx`
- `src/modules/cockpit/tests/cockpitCardDetailsSelectable.test.tsx`
- `src/modules/cockpit/tests/cockpitCardDuplicates.test.ts`
- `src/modules/cockpit/tests/cockpitCardFeedback.test.ts`
- `src/modules/cockpit/tests/CockpitCardList.test.tsx`
- `src/modules/cockpit/tests/CockpitCard.test.tsx`
- `src/modules/cockpit/tests/cockpitColumnController.test.ts`
- `src/modules/cockpit/tests/CockpitColumn.test.tsx`
- `src/modules/cockpit/workspace/CockpitColumn.tsx`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/types/cockpit-cards.ts`
- `tasks/gap-routine-architecture-analysis-cockpit-contract-behavior-mix.md`