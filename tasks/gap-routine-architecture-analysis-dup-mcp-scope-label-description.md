---
id: gap-routine-architecture-analysis-dup-mcp-scope-label-description
title: "architecture-analysis: archguard group d021592667b8c5ef: getScopeLabel
  and getScopeDescription share the same scope×mode branch tree (82 tokens / 15
  lines) and differ only in trans"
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
archguard group d021592667b8c5ef: getScopeLabel and getScopeDescription share the same scope×mode branch tree (82 tokens / 15 lines) and differ only in translated strings — a new scope must be added twice or the pair drifts.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796298777147` · ts `2026-12-03T11:52:57.147Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`getScopeLabel`、`getScopeDescription`
- 涉及文件：
- `src/modules/mcp/McpServerFormModal.tsx:28`
- `src/modules/mcp/McpServerFormModal.tsx:40`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract one SCOPE_COPY table keyed by `${scope}:${mode}` returning {label,description} and derive both helpers; AC: single branch tree, all mcp form translation keys still resolved, McpServerFormModal tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-03T11:52:57.147Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-mcp-scope-label-description`（routine `architecture-analysis`，runId `architecture-analysis-1796298777147`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 完成记录（复核与处置证据）

**复核**：`src/modules/mcp/McpServerFormModal.tsx`（develop 侧）第 28–38 行 `getScopeLabel` 与第 40–54 行
`getScopeDescription` 各带一棵完全同构的 `scope` 两层分支（`user` / `local` / 其余=`project`，再按
`mode === 'global'` 二选一），两棵树唯一差别是返回的翻译 key 后缀（`*Desc`）。finding 描述属实，判 `confirmed`。

**处置：修掉**（commit `459d571dc`，task 分支）。新增单一 `SCOPE_COPY: Record<`${McpScope}:${McpFormMode}`, {label,description}>`
表，六个 `(scope, mode)` 组合各一行；`getScopeLabel` / `getScopeDescription` 都改为
`t(getScopeCopy(scope, mode).label|description)` 的纯查表，scope×mode 的分支树只此一处（实为 0 个分支）。
翻译 key 字面量原样保留，未新增/删除任何 key。

**实跑读数**（worktree `gap-routine-architecture-analysis-dup-mcp-scope-label-description`，HEAD `459d571dc`）：

- `npm run typecheck`（client + server + scripts 三个 tsc 工程）→ 通过，无输出。
- `bash scripts/with-memory-cap.sh npx vitest run src/modules/mcp` → `1 passed (1)` 文件、`3 passed (3)` 用例。
  本仓没有单独的 `McpServerFormModal` 测试文件；mcp 模块现有测试套件即上表，全绿。
- 行为等价探针（从 `git show develop:…` 取旧实现、剥类型后用 mock `t(key)=>key` 逐 `(scope, mode)` 求值，
  再与新的 `SCOPE_COPY` 表比对）→ 6/6 组合的 label/description key 与旧实现逐字相同。
- 单分支树读数：copy 块（`SCOPE_COPY` → `getScopeDescription` 结束）内 `if (` / `scope ===` / `mode ===`
  命中数 = 0；文件其余 4 处为与本 pair 无关的 UI 渲染分支。
- 翻译 key 解析：copy 块引用的 10 个 `mcpForm.scopes.*` key，在 `en`、`id` 两个 locale 直接命中；
  其余 10 个 locale 走 `src/modules/i18n/config.ts` 的 `fallbackLng: 'en'` 解析，own-or-en 逐 key 检查
  0 个 unresolved（沿用旧实现的同一组 key，故与改动前一致）。
- `npx oxlint src/modules/mcp/McpServerFormModal.tsx` → 无告警。

## ADR-007 暗轴记录
该轴仍暗,理由:本任务是单文件内等价重构（重复分支树改为查表），不产出架构轴读数

## Touches
- `src/modules/mcp/McpServerFormModal.tsx`
- `tasks/gap-routine-architecture-analysis-dup-mcp-scope-label-description.md`