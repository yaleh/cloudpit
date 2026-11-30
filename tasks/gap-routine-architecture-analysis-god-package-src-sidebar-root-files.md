---
id: gap-routine-architecture-analysis-god-package-src-sidebar-root-files
title: "architecture-analysis: archguard (src scope) still reads modules/sidebar
  at 25 direct files (tooManyFiles, minFiles 20), unchanged by the 2026-11-04
  hook split; the 12-file project"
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
archguard (src scope) still reads modules/sidebar at 25 direct files (tooManyFiles, minFiles 20), unchanged by the 2026-11-04 hook split; the 12-file project/session component set has ZERO import edges back to the remaining 13 root files (measured with scanFileImportGraph), so it can move to a leaf subpackage without closing a directory SCC.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796039503861` · ts `2026-11-30T11:51:43.861Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`SidebarProjectList`、`SidebarProjectItem`、`SidebarSessionItem`、`SidebarContent`
- 涉及文件：
- `src/modules/sidebar/SidebarContent.tsx:13`
- `src/modules/sidebar/SidebarProjectItem.tsx:9`
- `src/modules/sidebar/SidebarSessionItem.tsx:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Move SidebarProject{List,Item,ActionsMenu,Sessions,ProjectsState}, TaskIndicator, QuayIndicator, SidebarSessionItem, SessionFilterBar, ResidentMark, SessionBranchBadge, SessionOptions to src/modules/sidebar/projects/ and re-point specifiers; AC: archguard fileCount 25->13 (<20) and scanFileImportGraph(src).nonTrivialSccs stays [9,3,2].

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-30T11:51:43.861Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-src-sidebar-root-files`（routine `architecture-analysis`，runId `architecture-analysis-1796039503861`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/sidebar/SidebarContent.tsx`
- `src/modules/sidebar/SidebarProjectItem.tsx`
- `src/modules/sidebar/SidebarSessionItem.tsx`
- `tasks/gap-routine-architecture-analysis-god-package-src-sidebar-root-files.md`