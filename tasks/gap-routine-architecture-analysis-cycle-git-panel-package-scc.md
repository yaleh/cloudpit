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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `cycle-git-panel-package-scc`（routine `architecture-analysis`，runId `architecture-analysis-1795953075105`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/git-panel/GitPanel.tsx`
- `src/modules/git-panel/changes/FileChangeItem.tsx`
- `src/modules/git-panel/history/CommitHistoryItem.tsx`
- `tasks/gap-routine-architecture-analysis-cycle-git-panel-package-scc.md`