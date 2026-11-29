---
id: gap-routine-architecture-analysis-dup-save-status-auto-clear-effect
title: "architecture-analysis: archguard group 42ea3ae4 (52 tokens / 8 lines, 3
  members): the same 'if status null return; setTimeout(clear, N); clearTimeout
  cleanup' effect is written in "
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
archguard group 42ea3ae4 (52 tokens / 8 lines, 3 members): the same 'if status null return; setTimeout(clear, N); clearTimeout cleanup' effect is written in three hooks, differing only in the timeout literal

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795693758156` · ts `2026-11-26T11:49:18.156Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useMcpServers`、`useSettingsController`、`useProviderSkills`
- 涉及文件：
- `src/modules/mcp/hooks/useMcpServers.ts:490`
- `src/modules/settings/hooks/useSettingsController.ts:325`
- `src/modules/skills/hooks/useProviderSkills.ts:320`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract useAutoClear(setter, ms) into src/shared/hooks and use it at all three sites; AC: one implementation, the 2000/2000/6000 ms timings preserved and their tests green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-26T11:49:18.156Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-save-status-auto-clear-effect`（routine `architecture-analysis`，runId `architecture-analysis-1795693758156`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Verification
处置：已修掉。三处手写 effect 收敛为 `src/shared/hooks/useAutoClear.ts` 的唯一实现，调用点保留原延迟（2000 / 2000 / 6000 ms）。

读数（在任务 worktree 提交 `de1563f45` 上实跑）：
- `grep -rn "window.setTimeout(() => setSaveStatus(null" src/` → 0 命中（旧三份实现已不存在）
- `grep -rln "useAutoClear" src/` → `src/shared/hooks/useAutoClear.ts` + 3 个调用点（mcp / settings / skills）
- `npx vitest run src/shared/tests/useAutoClear.test.tsx` → 5 passed（null 不排程、2000 ms 边界、6000 ms、重复设置重置计时、卸载清理）
- `npx vitest run src/modules/mcp/tests/mcpServersManaged.test.ts src/modules/settings/tests/settingsControllerCodeEditor.test.ts src/modules/settings/tests/mcpNavigationSettings.test.tsx` → 13 passed
- `node --import tsx --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 15 passed（新 hook 无出边，不新增环）
- `npm run typecheck`：本任务文件无错误；仅有既有 `shared/asr/list/sensevoice-core/index.ts` 的 `@falcon/sensevoice` 缺失错误（develop 既有，另有 gap-ac332 / gap-ac455 在管）

ADR-007（暗轴读数）：
- L_D phase-declare: docLines=0 codeLines=169 ratio=0.000 verdict=PASS（numstat = `git diff --numstat develop...HEAD`）

## Touches
- `src/modules/mcp/hooks/useMcpServers.ts`
- `src/modules/settings/hooks/useSettingsController.ts`
- `src/modules/skills/hooks/useProviderSkills.ts`
- `src/shared/hooks/useAutoClear.ts` (new)
- `src/shared/tests/useAutoClear.test.tsx` (new)
- `tasks/gap-routine-architecture-analysis-dup-save-status-auto-clear-effect.md`

## Blocker

**2026-11-29T12:36:27.557Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-save-status-auto-clear-effect — Touches cover new/moved .ts files (1); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-save-status-auto-clear-effect...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：790fc9cc-643d-44b9-a055-adf888bbab76
