---
id: gap-routine-architecture-analysis-dup-format-timestamp-helpers
title: "architecture-analysis: archguard group 8825743286c6e5be: formatTimestamp
  and formatUpdatedAt are byte-identical except the null fallback ('never' vs
  '—') (54 tokens / 8 lines); the"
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
archguard group 8825743286c6e5be: formatTimestamp and formatUpdatedAt are byte-identical except the null fallback ('never' vs '—') (54 tokens / 8 lines); the distinction is a parameter, not a second implementation.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796298777147` · ts `2026-12-03T11:52:57.147Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`formatTimestamp`、`formatUpdatedAt`
- 涉及文件：
- `src/modules/quay/QuayPanel.tsx:144`
- `src/modules/quay/QuayPanel.tsx:160`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Collapse into formatNullableTimestamp(value, fallback) with two thin call sites; AC: one date-parse implementation, both placeholders preserved, QuayPanel tests green.

## Disposition
修掉（duplication removal），不是「已有机制在管」。

- 唯一的日期解析实现：`src/modules/quay/QuayPanel.tsx:150` `formatNullableTimestamp(value: string | null, fallback: string): string`。
- `formatTimestamp`（:159）与 `formatUpdatedAt`（:170）各缩为一行转发，分别传 `'never'` 与 `'—'`，占位符契约与 JSDoc 原样保留。
- 复核读数：`grep -n "new Date(value)" src/modules/quay/QuayPanel.tsx` 只剩 :155 一处，两函数的 `Number.isNaN(...) ? value : date.toLocaleString()` 分支已合并。
- 实测（worktree `gap-routine-architecture-analysis-dup-format-timestamp-helpers`，merge develop 前）：
  - `npx vitest run src/modules/quay/tests/QuayPanel.test.tsx`：40 passed（含 null 行显示 `—`、不显示 `never`/`Invalid Date` 的两臂断言）。
  - `npx tsc --noEmit -p tsconfig.json`：exit 0。
  - `npx oxlint src/modules/quay/QuayPanel.tsx`：仅两条既有 warning（:317 fast-refresh、:953 Date.now 纯函数），本次改动零新增。

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-03T11:52:57.147Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-format-timestamp-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1796298777147`）所描述的问题被复核并处置
  证据：见 `## Disposition` —— 复核确认为真重复；日期解析收敛到 `formatNullableTimestamp` 一处，`formatTimestamp`/`formatUpdatedAt` 成为保留各自占位符的薄调用点（`grep "new Date(value)"` 只剩 1 处）。
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案
  证据：已修掉，并附可复跑读数：QuayPanel 测试 40 passed、客户端 tsc exit 0、oxlint 无新增问题。

## DoD
- [x] 上面的判据实跑通过
  证据：`npx vitest run src/modules/quay/tests/QuayPanel.test.tsx`（40 passed）与 `npx tsc --noEmit -p tsconfig.json`（exit 0）均在 worktree 实跑通过；oxlint 仅剩 :317、:953 两条既有 warning。
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑
  证据：实现、测试与提交由本任务的派发链 worker 执行；例程只机械立案（finding 载体见 `## Finding`）。

## Touches
- `src/modules/quay/QuayPanel.tsx`
- `tasks/gap-routine-architecture-analysis-dup-format-timestamp-helpers.md`

## ADR-007 dark axis
- 该轴仍暗,理由:本任务只做 QuayPanel 内前端日期格式化去重，未产生可比的 L_D/L_G 架构读数；改动限于单文件内部，目录/包环结构未变。
