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
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-sidebar-root-files`（routine `architecture-analysis`，runId `architecture-analysis-1796039503861`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录（处置 = 修掉）
把 12 个 project/session 组件从 `src/modules/sidebar/` 搬进叶子子包 `src/modules/sidebar/projects/`，并重指所有 `@/modules/sidebar/<name>` specifier（root 组件、barrel、模块内测试、Vite 模块 URL）。这 12 个文件对剩余 13 个 root 文件零出边（实测 scanFileImportGraph），故新叶子是单向的 root -> projects，不闭合任何目录/模块 SCC。

- archguard（src scope，analyze 后 query --package-stats）：
  - 改前根包 `modules/sidebar`：files=25, entities=24。
  - 改后根包 `modules/sidebar`：files=13, entities=12；新叶子 `modules/sidebar/projects`：files=12, entities=12。
  - `--package-stats-min-files 20` 改后返回「No package statistics available」= 0 个 god package。
- scanFileImportGraph(src)（server/shared/imports/import-graph.ts，同一 scanner 前后两读）：files=780、fileEdges=2426、nonTrivialSccs 大小 `[9,3,2]` 改前改后一致；三组仍是 architecture/render[9]、chat-voice/voice-realtime[3]、architecture/layout/engine[2]。
- 目录级 scanImportGraph(src).nonTrivialSccs = `[]`（改前改后一致，未新增目录环）；模块级 moduleSccGroups = `[]`。
- `npm run typecheck`（tsconfig + server + scripts）绿。
- `npx vitest run src/modules/sidebar/tests`：22 文件 / 131 用例全绿。
- `frontend-import-cycle-budget.test.ts` 与 `architecture-ratchet.test.ts`：21 用例全绿（含 `(file-tree) sccs=[9,3,2]`）。
- anti-drift Touches 硬门：本任务在 worktree 上实跑通过（30 个改动文件全部在 Touches 内）。

## ADR-007 轴记录
本次结构改动的 graph 轴已实测（archguard src scope 的 package-stats + scanFileImportGraph(src) 的文件/目录环读数），god-package 轴清零：
- L_G archguard: godPackagesAtMinFiles20=0

## Touches
- `src/modules/sidebar/SidebarContent.tsx`
- `src/modules/sidebar/SidebarRecentConversations.tsx`
- `src/modules/sidebar/index.ts`
- `src/modules/sidebar/projects/SidebarProjectList.tsx`
- `src/modules/sidebar/projects/SidebarProjectItem.tsx`
- `src/modules/sidebar/projects/SidebarProjectActionsMenu.tsx`
- `src/modules/sidebar/projects/SidebarProjectSessions.tsx`
- `src/modules/sidebar/projects/SidebarProjectsState.tsx`
- `src/modules/sidebar/projects/TaskIndicator.tsx`
- `src/modules/sidebar/projects/QuayIndicator.tsx`
- `src/modules/sidebar/projects/SidebarSessionItem.tsx`
- `src/modules/sidebar/projects/SessionFilterBar.tsx`
- `src/modules/sidebar/projects/ResidentMark.tsx`
- `src/modules/sidebar/projects/SessionBranchBadge.tsx`
- `src/modules/sidebar/projects/SessionOptions.tsx`
- `src/modules/sidebar/tests/QuayIndicator.test.tsx`
- `src/modules/sidebar/tests/RunningViewPhase.test.tsx`
- `src/modules/sidebar/tests/SidebarProjectItem.test.tsx`
- `src/modules/sidebar/tests/SidebarProjectItemTaskCounts.test.tsx`
- `src/modules/sidebar/tests/debugAgentIdentity.test.tsx`
- `src/modules/sidebar/tests/projectListRenderBudget.test.tsx`
- `src/modules/sidebar/tests/projectToggleExpansion.test.tsx`
- `src/modules/sidebar/tests/recentConversationRowActions.test.tsx`
- `src/modules/sidebar/tests/sessionFilterBar.test.tsx`
- `src/modules/sidebar/tests/sessionFilterEditor.test.tsx`
- `src/modules/sidebar/tests/sessionOptionsHideSimilar.test.tsx`
- `src/modules/sidebar/tests/sessionTitleSurfaces.test.tsx`
- `src/modules/sidebar/tests/sidebarBackdropLayer.test.tsx`
- `src/modules/sidebar/tests/sidebarResize.test.ts`
- `src/modules/sidebar/tests/sidebarRowProps.test.tsx`
- `scripts/session-activity-restart-check.mjs`
- `tasks/gap-routine-architecture-analysis-god-package-src-sidebar-root-files.md`
