---
id: gap-routine-architecture-analysis-cycle-git-panel-package-scc
title: "architecture-analysis: 3-package SCC (git-panel, git-panel/changes,
  git-panel/history): GitPanel imports ChangesView/HistoryView while both
  subviews import GitDiffViewer back from "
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
3-package SCC (git-panel, git-panel/changes, git-panel/history): GitPanel imports ChangesView/HistoryView while both subviews import GitDiffViewer back from the git-panel root.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795953075105` · ts `2026-11-29T11:51:15.105Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`GitPanel`、`ChangesView`、`CommitHistoryItem`、`GitDiffViewer`
- 涉及文件：
- `src/modules/git-panel/GitPanel.tsx:8`
- `src/modules/git-panel/changes/FileChangeItem.tsx:6`
- `src/modules/git-panel/history/CommitHistoryItem.tsx:8`
- kind：`cycle`
- verdict：`confirmed`

## Requested action
Extract GitDiffViewer.tsx into git-panel/diff/ as a leaf imported by changes/ and history/; the subviews must not import the git-panel root.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-29T11:51:15.105Z

## Disposition

**复核（finding 复现）**：该 SCC 已被本仓的目录级棘轮逐字钉住 ——
`server/shared/tests/frontend-import-cycle-budget.test.ts` 的 `CYCLE_GROUPS` 里就是
`modules/git-panel` / `modules/git-panel/changes` / `modules/git-panel/history`。用同一支扫描器
（`server/shared/import-graph.ts`，与 AC-394 共用的 walk/resolver/Tarjan）在 develop 树上直跑，
读数 `directorySccs=3`，其中一组与该三元组逐成员一致。环内边逐条复核：
`GitPanel.tsx:8` → `changes/ChangesView`、`GitPanel.tsx:9` → `history/HistoryView`；
`changes/FileChangeItem.tsx:6` 与 `history/CommitHistoryItem.tsx:8` → 根目录的 `GitDiffViewer`，
因此 `modules/git-panel/changes -> modules/git-panel` 与 `modules/git-panel/history -> modules/git-panel`
两条回边闭合了环。

**处置：修掉（不是「已注意到」）**
- 新增叶子包 `src/modules/git-panel/diff/`，`GitDiffViewer.tsx` 整体迁入（`git mv`，内容不变）。该文件只 import `react`，对 `git-panel` 无任何出边。
- `changes/FileChangeItem.tsx` 与 `history/CommitHistoryItem.tsx` 改从 `@/modules/git-panel/diff/GitDiffViewer` 取组件 ⇒ 两条回边消失；根目录 `GitPanel.tsx` → changes/history 保持单向。
- 棘轮按规则同提交下调：in-file `CYCLE_GROUPS` 与 committed JSON 的 `cycleGroups` 同时去掉该组，并按同一次 walk 重测 provenance 读数；模块级 SCC 不变（仍为空）。

**实跑证据（本任务 worktree，最终 merge develop `157902b92` 之后）**
- 同一扫描器的 A/B：develop 树（`git archive develop src`）`directorySccs=3 files=776 dirs=147 staticFileEdges=2784`，含 git-panel 三元组；
  本任务树 `directorySccs=2 files=776 dirs=148 staticFileEdges=2784`，git-panel 三元组消失，只剩 cockpit 与 settings 两组。
  边读数：`modules/git-panel/changes -> modules/git-panel/diff`、`modules/git-panel/history -> modules/git-panel/diff` 为单向；
  不存在 `modules/git-panel/changes|history -> modules/git-panel` 回边。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → `tests 15 / pass 15 / fail 0`（下调前同一文件在 `assertCycleBudget` 红，actual 少了 git-panel 组 —— 这就是本改动造成的收缩）；最终 merge 后复跑仍 `15/15`。
- 覆盖受影响组件的 `npx vitest run src/modules/chat/tests/uiNavigate.test.tsx src/modules/chat/tests/uiStateResponder.test.tsx` → `Test Files 2 passed (2)`、`Tests 40 passed (40)`；最终 merge 后复跑同值。
- `npx oxlint src/modules/git-panel src/modules/chat/tests/uiNavigate.test.tsx` → exit 0（仅既有 `react(set-state-in-effect)` warning，来自未改动文件）。
- `npm run typecheck` → exit 0（`tsconfig.json` / `server/tsconfig.json` / `scripts/tsconfig.json` 三条 tsc 全绿）。首次在最终 merge 前跑为 exit 2，红点是两条既有 `TS2307`（`shared/asr/list/sensevoice-core/index.ts` 的 `@falcon/sensevoice/node-production`，归 ready 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`），该修复随 develop `157902b92` 落地后消失；本 diff 未新增任何 tsc 错误。机械 `fan-in-ts-typecheck-gate --check-only` 读数：`required=false`、`reason=no-new-moved-ts-in-touches`、`verdict=admitted`（它只认 `--diff-filter=ACR` 的 `.ts`；本任务移动的是 `.tsx`、测试改动是 `M`）。
- 全量 suite 未在本任务内跑：按 worker 约定由 driver 的机械 fan-in 执行。

- L_G frontend-import-cycle-budget: git-panel-package-scc dirScc=2 (pre=3)
- L_G frontend-import-cycle-budget: cycleGroups=2 files=776 staticFileEdges=2784 nodeCount=148

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cycle-git-panel-package-scc`（routine `architecture-analysis`，runId `architecture-analysis-1795953075105`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/git-panel/GitPanel.tsx`
- `src/modules/git-panel/GitDiffViewer.tsx`
- `src/modules/git-panel/diff/GitDiffViewer.tsx`
- `src/modules/git-panel/changes/FileChangeItem.tsx`
- `src/modules/git-panel/history/CommitHistoryItem.tsx`
- `server/shared/tests/frontend-import-cycle-budget.test.ts`
- `server/shared/tests/frontend-import-cycle-budget.baseline.json`
- `tasks/gap-routine-architecture-analysis-cycle-git-panel-package-scc.md`