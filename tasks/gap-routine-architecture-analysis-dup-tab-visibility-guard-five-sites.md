---
id: gap-routine-architecture-analysis-dup-tab-visibility-guard-five-sites
title: "architecture-analysis: Loose-threshold group d305c0294a1a8f50 (51 tokens
  / 3 statements / 11 lines) shows the two tab-validity hooks byte-identical
  apart from the tab literal, and "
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
Loose-threshold group d305c0294a1a8f50 (51 tokens / 3 statements / 11 lines) shows the two tab-validity hooks byte-identical apart from the tab literal, and the same 'predicate && activeTab === X -> setActiveTab(chat)' guard is re-inlined for tasks, browser and shell in WorkspaceMain.tsx — one behaviour implemented five times across two modules.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796644427473` · ts `2026-12-07T11:53:47.473Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useEnsureQuayTabVisible`、`useEnsureArchitectureTabVisible`
- 涉及文件：
- `src/modules/quay/hooks/useQuayTabVisibility.ts:21`
- `src/modules/architecture/hooks/useArchitectureTabVisibility.ts:24`
- `src/modules/project-workspace/WorkspaceMain.tsx:241`
- `src/modules/project-workspace/WorkspaceMain.tsx:248`
- `src/modules/project-workspace/WorkspaceMain.tsx:331`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract one generic guard (e.g. src/shared/hooks/useEnsureTabVisible.ts taking visible+tab+activeTab+setActiveTab), make the three inline effects and both per-tab hooks delegate to it; AC: no inline tasks/browser/shell guard remains in WorkspaceMain.tsx, the two hook files contain no local useEffect body, quayTabVisibility and architectureTab tests stay green, and the directory SCC count stays 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-07T11:53:47.473Z

## 处置
已按 Requested action 实施（提交 d6a6e3e34）：新增 `src/shared/hooks/useEnsureTabVisible.ts`，签名
`(visible, tab, activeTab, setActiveTab)`；`WorkspaceMain` 的 tasks/browser/shell 三个内联 effect 与
`useEnsureQuayTabVisible`/`useEnsureArchitectureTabVisible` 两个 per-tab hook 全部改为委托该守卫。

逐条判据实跑证据：
- 证据 1（两 hook 文件无本地 useEffect 体）：`grep -n "useEffect" src/modules/quay/hooks/useQuayTabVisibility.ts src/modules/architecture/hooks/useArchitectureTabVisibility.ts` → 无命中。
- 证据 2（WorkspaceMain 无内联 tasks/browser/shell 守卫）：`grep -n "activeTab === 'tasks'\|activeTab === 'browser'\|activeTab === 'shell'" src/modules/project-workspace/WorkspaceMain.tsx` → 仅余渲染/挂载闸门（471/478/505/561/564），不存在 `!visible && activeTab === X -> setActiveTab('chat')` 内联守卫；三个调用点改为 `useEnsureTabVisible(...)`（243/244/322）。
- 证据 3（quayTabVisibility + architectureTab 绿）：`npx vitest run src/modules/quay/tests/quayTabVisibility.test.tsx src/modules/architecture/tests/architectureTab.test.tsx` → 2 files / 132 tests passed。
- 证据 4（WorkspaceMain 相关测试）：`npx vitest run src/modules/chat/tests/chatBannersPaused.test.ts src/modules/chat/tests/chatMessageLocate.test.tsx src/modules/project-workspace/tests/workspaceTabsResponsive.test.tsx` → 3 files / 29 tests passed。
- 证据 5（directory SCC 读数）：`bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 15/15 passed；CYCLE_GROUPS 为空，目录 SCC 读数 0。
- 证据 6（类型）：`npm run typecheck` → 通过（client/server/scripts 三个 project 均无错）。

ADR-007 dark-axis record:
- L_D src directory SCC: cycles=0

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-tab-visibility-guard-five-sites`（routine `architecture-analysis`，runId `architecture-analysis-1796644427473`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/quay/hooks/useQuayTabVisibility.ts`
- `src/modules/architecture/hooks/useArchitectureTabVisibility.ts`
- `src/modules/project-workspace/WorkspaceMain.tsx`
- `src/shared/hooks/useEnsureTabVisible.ts`
- `tasks/gap-routine-architecture-analysis-dup-tab-visibility-guard-five-sites.md`