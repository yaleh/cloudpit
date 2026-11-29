---
id: gap-routine-architecture-analysis-cycle-cockpit-package-scc
title: "architecture-analysis: 4-package SCC (modules/cockpit, cockpit/cards,
  cockpit/hooks, cockpit/workspace): index.ts:115 imports cards/CockpitCardList
  while 7 cards/*.tsx import cockp"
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
4-package SCC (modules/cockpit, cockpit/cards, cockpit/hooks, cockpit/workspace): index.ts:115 imports cards/CockpitCardList while 7 cards/*.tsx import cockpitCardDescriptors back from the cockpit root, closing the loop.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795953075105` · ts `2026-11-29T11:51:15.105Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`CockpitCardList`、`cockpitCardDescriptor`、`useCockpitCards`、`CockpitPage`、`cockpitColumnController`
- 涉及文件：
- `src/modules/cockpit/index.ts:115`
- `src/modules/cockpit/cards/CockpitCardList.tsx:12`
- `src/modules/cockpit/cards/CockpitCardOptions.tsx:6`
- kind：`cycle`
- verdict：`confirmed`

## Requested action
Move cockpitCardDescriptors.ts (and the card-controller contract) into a zero-outbound leaf package cockpit/contract/ that cards, hooks and workspace import; keep cockpit/index.ts a pure re-export.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-29T11:51:15.105Z

## 处置
复核（读数，不是转抄）：用仓库自己的扫描器复现 —— `server/shared/import-graph.ts` 的同一 `collectTypeScriptSources` + `scanImportGraph` + `strongComponents`，以 `src/` 为根（`@/` 解析到 `src/`）。
- 目录粒度复现：4 员 SCC `{modules/cockpit, modules/cockpit/cards, modules/cockpit/hooks, modules/cockpit/workspace}`，与 finding 一致。
- 逐边复核：finding 点名的 `cards → cockpit(cockpitCardDescriptors)` 只是**闭合边之一**，不是全部。该 4 员组由三类回边闭合：`cards→根`（7 个 cards/*.tsx 读 cockpitCardDescriptors）；`hooks→根`（useInitiatives→cockpitView）；`workspace→根`（CockpitPage/CockpitStage/CockpitColumn/CockpitRoute/cockpitRouting 读根上的 CockpitInput、DecisionQueue、DeployReadiness、InitiativeView、cockpitIntent、cockpitQr、cockpitView、observationUri、cockpitEntry、CockpitRemote、ObservationPreview、ObservationWall）；另有 `hooks→cards`（useCockpitCards→cockpitCardController、useCockpitStartConversation→cockpitCardStartConversation）与 `hooks→workspace`（useCockpitColumn→cockpitColumnController）。因此**只搬 cockpitCardDescriptors 不会改变 SCC**，按 requested action 的意图做完整切分。
- 处置（修掉，不是「已注意到」）：
  - 新增零出边叶子包 `src/modules/cockpit/contract/`：cockpitCardDescriptors、cockpitView、cockpitIntent、cockpitQr、observationUri、cockpitEntry、cockpitCardController、cockpitCardStartConversation、cockpitCardFeedback、cockpitCardDuplicates、cockpitCardDerived、cockpitColumnController。它只 import `@/shared/**`、`@/modules/cockpit-contract`（既有零出边叶子）、`@/modules/chat`、`@/modules/quay`；对 cards/hooks/workspace/根**零出边**。
  - 把 workspace 挂载的 surface 组件（CockpitRemote、CockpitInput、DecisionQueue、DeployReadiness、InitiativeView、ObservationTile、ObservationPreview、ObservationWall）移入 `src/modules/cockpit/workspace/`。
  - 结果：`src/modules/cockpit/` 仅剩 `index.ts`（纯 re-export barrel），cards/hooks/workspace 不再有任何指向根的边；`cards↔hooks`、`hooks↔workspace` 由 controller 下沉到 contract 拆开。
  - 两个 pin 同批下调：`frontend-import-cycle-budget.test.ts` 的 `CYCLE_GROUPS` 与 committed JSON 同时移除该 4 员组（shrink-only 的合法下降）；`architecture-ratchet.baseline.json` 的 `oversizeFiles` 条目按新路径 re-key 并下调 1797→1703。

## 验证记录
（合并 develop 0a733160e 之后在任务 worktree 上实跑；不是计划值）
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → tests 15 / pass 15 / fail 0。实读（本轮合并 develop 后）：目录 `DIR SCCs` = 空（本分支下调 cockpit 组、develop 先后下调 git-panel 组与 settings/hooks+tabs 组，三方 sibling lowering 全部合入；同一 scanner 报 nonTrivialSccs=[]）；module SCC = 0；whole-tree file SCC = 既有 3 组（未新增）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → tests 6 / pass 6 / fail 0（仅「可下调基线」提示，无 violation）。
- `npx vitest run src/modules/cockpit src/modules/ui-scenario src/modules/sidebar src/modules/project-workspace src/modules/notices` → 76 files / 830 tests 全绿。
- `npx tsc --noEmit -p tsconfig.json` 与 `npx tsc --noEmit -p server/tsconfig.json` → 均 exit 0。
- 独立读数复算（复刻同一 scanner）：目录 `nonTrivialSccs` 不含 cockpit 组；module SCC 为空；文件数 776 / staticFileEdges 2785 / nodeCount 148。

- 本轮 merge develop 时两次 resolved 了 `frontend-import-cycle-budget` 的语义冲突：本分支下调 cockpit 组，develop 先下调 git-panel 组、后下调 settings/hooks+tabs 组，取语义并集 —— 三个目录组同时下调，`CYCLE_GROUPS` 与 committed JSON 均变为空数组（shrink-only 的合法下降）；合并树复测 files 776 / staticFileEdges 2785 / nodeCount 149 / unresolvedInternal 100 / nonLiteralDynamic 2 / nonTrivialSccs=[]。
- L_G frontend-import-cycle-budget: cycles=0 cockpit_group_members=0 module_scc_groups=0

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cycle-cockpit-package-scc`（routine `architecture-analysis`，runId `architecture-analysis-1795953075105`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/frontend-import-cycle-budget.baseline.json`
- `server/shared/tests/frontend-import-cycle-budget.test.ts`
- `server/shared/types/cockpit-cards.ts`
- `src/modules/cockpit/CockpitInput.tsx`
- `src/modules/cockpit/CockpitRemote.tsx`
- `src/modules/cockpit/DecisionQueue.tsx`
- `src/modules/cockpit/DeployReadiness.tsx`
- `src/modules/cockpit/InitiativeView.tsx`
- `src/modules/cockpit/ObservationPreview.tsx`
- `src/modules/cockpit/ObservationTile.tsx`
- `src/modules/cockpit/ObservationWall.tsx`
- `src/modules/cockpit/cards/CockpitBriefView.tsx`
- `src/modules/cockpit/cards/CockpitCard.tsx`
- `src/modules/cockpit/cards/CockpitCardConfirmBar.tsx`
- `src/modules/cockpit/cards/CockpitCardDetails.tsx`
- `src/modules/cockpit/cards/CockpitCardFacts.tsx`
- `src/modules/cockpit/cards/CockpitCardHeader.tsx`
- `src/modules/cockpit/cards/CockpitCardList.tsx`
- `src/modules/cockpit/cards/CockpitCardOptions.tsx`
- `src/modules/cockpit/cards/CockpitCardStartConversationAction.tsx`
- `src/modules/cockpit/cards/CockpitCardViz.tsx`
- `src/modules/cockpit/cards/cockpitCardController.ts`
- `src/modules/cockpit/cards/cockpitCardDerived.ts`
- `src/modules/cockpit/cards/cockpitCardDuplicates.ts`
- `src/modules/cockpit/cards/cockpitCardFeedback.ts`
- `src/modules/cockpit/cards/cockpitCardStartConversation.ts`
- `src/modules/cockpit/cockpitCardDescriptors.ts`
- `src/modules/cockpit/cockpitEntry.ts`
- `src/modules/cockpit/cockpitIntent.ts`
- `src/modules/cockpit/cockpitQr.ts`
- `src/modules/cockpit/cockpitView.ts`
- `src/modules/cockpit/contract/cockpitCardController.ts`
- `src/modules/cockpit/contract/cockpitCardDerived.ts`
- `src/modules/cockpit/contract/cockpitCardDescriptors.ts`
- `src/modules/cockpit/contract/cockpitCardDuplicates.ts`
- `src/modules/cockpit/contract/cockpitCardFeedback.ts`
- `src/modules/cockpit/contract/cockpitCardStartConversation.ts`
- `src/modules/cockpit/contract/cockpitColumnController.ts`
- `src/modules/cockpit/contract/cockpitEntry.ts`
- `src/modules/cockpit/contract/cockpitIntent.ts`
- `src/modules/cockpit/contract/cockpitQr.ts`
- `src/modules/cockpit/contract/cockpitView.ts`
- `src/modules/cockpit/contract/observationUri.ts`
- `src/modules/cockpit/hooks/useCockpitCards.ts`
- `src/modules/cockpit/hooks/useCockpitColumn.ts`
- `src/modules/cockpit/hooks/useCockpitStartConversation.ts`
- `src/modules/cockpit/hooks/useInitiatives.ts`
- `src/modules/cockpit/index.ts`
- `src/modules/cockpit/observationUri.ts`
- `src/modules/cockpit/tests/CockpitBriefView.test.tsx`
- `src/modules/cockpit/tests/CockpitCard.test.tsx`
- `src/modules/cockpit/tests/CockpitCardActionEntrySurfaces.test.tsx`
- `src/modules/cockpit/tests/CockpitCardCreateSession.test.tsx`
- `src/modules/cockpit/tests/CockpitCardList.test.tsx`
- `src/modules/cockpit/tests/CockpitColumn.test.tsx`
- `src/modules/cockpit/tests/CockpitPushToTalk.test.tsx`
- `src/modules/cockpit/tests/CockpitRemote.test.tsx`
- `src/modules/cockpit/tests/CockpitStage.test.tsx`
- `src/modules/cockpit/tests/DecisionQueue.test.tsx`
- `src/modules/cockpit/tests/DeployReadiness.test.tsx`
- `src/modules/cockpit/tests/InitiativeView.test.tsx`
- `src/modules/cockpit/tests/cockpitCardController.test.ts`
- `src/modules/cockpit/tests/cockpitCardDerived.test.ts`
- `src/modules/cockpit/tests/cockpitCardDescriptors.test.ts`
- `src/modules/cockpit/tests/cockpitCardDetailsEditOption.test.tsx`
- `src/modules/cockpit/tests/cockpitCardDetailsSelectable.test.tsx`
- `src/modules/cockpit/tests/cockpitCardDuplicates.test.ts`
- `src/modules/cockpit/tests/cockpitCardFeedback.test.ts`
- `src/modules/cockpit/tests/cockpitCardStartConversation.test.ts`
- `src/modules/cockpit/tests/cockpitColumnController.test.ts`
- `src/modules/cockpit/tests/cockpitEntry.test.ts`
- `src/modules/cockpit/tests/cockpitIntent.test.ts`
- `src/modules/cockpit/tests/cockpitQr.test.ts`
- `src/modules/cockpit/tests/cockpitRouting.test.ts`
- `src/modules/cockpit/tests/observationUri.test.ts`
- `src/modules/cockpit/workspace/CockpitColumn.tsx`
- `src/modules/cockpit/workspace/CockpitHeaderButton.tsx`
- `src/modules/cockpit/workspace/CockpitInput.tsx`
- `src/modules/cockpit/workspace/CockpitPage.tsx`
- `src/modules/cockpit/workspace/CockpitRemote.tsx`
- `src/modules/cockpit/workspace/CockpitRoute.tsx`
- `src/modules/cockpit/workspace/CockpitStage.tsx`
- `src/modules/cockpit/workspace/DecisionQueue.tsx`
- `src/modules/cockpit/workspace/DeployReadiness.tsx`
- `src/modules/cockpit/workspace/InitiativeView.tsx`
- `src/modules/cockpit/workspace/ObservationPreview.tsx`
- `src/modules/cockpit/workspace/ObservationTile.tsx`
- `src/modules/cockpit/workspace/ObservationWall.tsx`
- `src/modules/cockpit/workspace/cockpitColumnController.ts`
- `src/modules/cockpit/workspace/cockpitRouting.ts`
- `src/shared/types.ts`
- `tasks/gap-routine-architecture-analysis-cycle-cockpit-package-scc.md`

## Blocker

**2026-11-29T13:30:40.345Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/frontend-import-cycle-budget.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/frontend-import-cycle-budget.baseline.json
Auto-merging server/shared/tests/frontend-import-cycle-budget.test.ts
CONFLICT (content): Merge conflict in server/shared/tests/frontend-import-cycle-budget.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：66825e26-b813-46a0-9bb5-d9ba030476fe
