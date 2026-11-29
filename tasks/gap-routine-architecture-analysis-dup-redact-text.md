---
id: gap-routine-architecture-analysis-dup-redact-text
title: "architecture-analysis: `redactDiagnosticsText` and `redactLogText` are
  the same REDACTION_RULES loop (archguard: 49 tokens, 7 lines) in the
  diagnostics service and the log ring, i."
status: needs-human
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
depends_on:
  - gap-ac332-typecheck-red-sensevoice-core-falcon-import
---
## Finding
`redactDiagnosticsText` and `redactLogText` are the same REDACTION_RULES loop (archguard: 49 tokens, 7 lines) in the diagnostics service and the log ring, i.e. two redaction policies that must not drift.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795780166272` · ts `2026-11-27T11:49:26.272Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`redactDiagnosticsText`、`redactLogText`
- 涉及文件：
- `server/modules/diagnostics/diagnostics.service.ts:139`
- `server/shared/log-ring.ts:163`
- kind：`duplication`
- verdict：`real-duplication`

## Requested action
Move the redaction loop to `server/shared` and have both call it; AC: diagnostics and log-ring tests pass and the group disappears from detect_duplicates.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-27T11:49:26.272Z

## Disposition
两份策略（diagnostics wire text / log-ring stored lines）的规则表本来就不同，且不得互相漂移，故**只搬循环**：
新增 `server/shared/redaction.ts` 的 `applyRedactionRules(text, rules)`，两个 `redact*Text` 各自保留
`REDACTION_RULES` 并委托调用。规则行为不变，重复的 reduce 只剩一处。

- L_D archguard detect_duplicates group 497f0356: tokens_before=49 tokens_after=0
- 读数命令：`detectDuplicates(root, ['server/modules/diagnostics','server/shared'], {minStatements:2,minTokens:20})`
- 改前：groups 含 497f0356（redactDiagnosticsText 139-145 / redactLogText 163-169）；改后：该组消失（groups 4→3，剩余三组与本 finding 无关）
- 通过证据：`server/shared/tests/log-ring.test.ts` 9/9、`server/modules/diagnostics/tests/diagnostics-service.test.ts` 6/6；architecture-ratchet 6/6、server-import-cycle-budget 38/38 全绿

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-redact-text`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/diagnostics/diagnostics.service.ts`
- `server/shared/log-ring.ts`
- `server/shared/redaction.ts`
- `tasks/gap-routine-architecture-analysis-dup-redact-text.md`

## Blocker

**2026-11-29T12:45:38.335Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-redact-text — Touches cover new/moved .ts files (1); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-redact-text...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：bda091f0-5283-4b85-aeb1-a1273a072b96
