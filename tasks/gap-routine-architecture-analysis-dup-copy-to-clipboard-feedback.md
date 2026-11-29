---
id: gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback
title: "architecture-analysis: archguard group 45540a5d (61 tokens / 9 lines):
  copy-text + set-tick + 2s reset + error log is duplicated verbatim between the
  two settings sections, differi"
status: needs-human
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
archguard group 45540a5d (61 tokens / 9 lines): copy-text + set-tick + 2s reset + error log is duplicated verbatim between the two settings sections, differing only in the label string

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795693758156` · ts `2026-11-26T11:49:18.156Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`copyEndpoint`、`copySecret`
- 涉及文件：
- `src/modules/settings/tabs/api-settings/sections/McpGatewaySection.tsx:26`
- `src/modules/settings/tabs/api-settings/sections/NewOAuthClientAlert.tsx:26`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract a useCopyFeedback(label) hook; AC: both sections call it and the copied-tick reset plus error-log criteria stay green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-26T11:49:18.156Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-copy-to-clipboard-feedback`（routine `architecture-analysis`，runId `architecture-analysis-1795693758156`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
- 处置：提取 `useCopyFeedback(label)`（`src/modules/settings/hooks/useCopyFeedback.ts`）。`McpGatewaySection.copyEndpoint` 与 `NewOAuthClientAlert.copySecret` 的 9 行块（copy-text + `setCopied(true)` + 2s reset + `Failed to copy <label>` 日志）合并为一处实现，两处均改为调用该 hook；label 由调用方传入（`'MCP endpoint'` / `'OAuth client secret'`），失败日志文案与改动前逐字一致。hook 额外在卸载时/重复 copy 时清掉 pending reset（原实现会留下孤儿计时器、且第二次 copy 会被第一次的计时器提前清 tick）。
- 判据实跑：
  - `npx vitest run src/modules/settings/tests/useCopyFeedback.test.tsx` → 4 passed。覆盖：copy 后 tick 置位、1999ms 仍在窗口内、2000ms 复位；重复 copy 重启窗口；copy 抛错时 tick 不置位且按传入 label 记 `Failed to copy <label>: <error>`；两个 label 的日志前缀不同（证明确实消费参数而非共享常量）。
  - `npx vitest run src/modules/settings/tests` → 23 files / 112 tests all passed（含 `i18nMcpSettingsCompleteness`、`i18nConnectedAppsCompleteness`、`mcpNavigationSettings`——两个 section 的 i18n 契约与渲染它们的 tab 仍绿；整个 settings 模块无回归）。
  - `npx oxlint` 四个改动文件 → clean。
  - `npx tsc --noEmit -p tsconfig.json` → 只剩 develop 既有的 `shared/asr/list/sensevoice-core/index.ts` 对 `@falcon/sensevoice/node-production` 的 TS2307（环境缺失，与本次改动文件无关）。
- 残留：`src/modules/settings/hooks/useCredentialsSettings.ts` 另有一处同形但非逐字的 copy 块（不同 state 名与日志文案），不在 finding 点名的两个载体与 Touches 范围内，未改动。
- Effect prediction：两个载体不再含该重复块；`concept_recurs_after_merge` 的零复发由下一次 routine 运行复核。

该轴仍暗,理由:本任务是 settings 前端组件的重复代码提取，不涉及依赖图/分层轴（L_D/L_G）读数

## Touches
- `src/modules/settings/tabs/api-settings/sections/McpGatewaySection.tsx`
- `src/modules/settings/tabs/api-settings/sections/NewOAuthClientAlert.tsx`
- `src/modules/settings/hooks/useCopyFeedback.ts` (new)
- `src/modules/settings/tests/useCopyFeedback.test.tsx` (new)
- `tasks/gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback.md`

## Blocker

**2026-11-29T12:07:23.163Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback — Touches cover new/moved .ts files (1); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-copy-to-clipboard-feedback...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：9a83bb1e-cfa7-4e73-b19e-17226eddec4b
