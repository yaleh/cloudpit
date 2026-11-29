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

**2026-11-29T11:49:31.526Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-redact-text — Touches cover new/moved .ts files (1); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-redact-text...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：17b6671d-e00a-4214-8adf-2c69ff753f5b

**2026-11-29（CONTINUE 轮）— 实现与判据复验全绿；唯一阻塞是 develop 级既有 typecheck 红（外部任务），已 park needs-human**

- 本任务自身读数（工作量确认，不重做 3 个提交）：`git diff --stat develop...HEAD` 只含 3 个声明文件（`server/shared/redaction.ts` 新增，`diagnostics.service.ts`/`log-ring.ts` 改为委托 `applyRedactionRules`）。
- scoped 测试：`log-ring.test.ts` 9 + `diagnostics-service.test.ts` 6 = **15/15 pass**（tsx --test，exit 0）。
- 架构门：`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` = **20/20 pass**（新增 `server/shared/redaction.ts` 不引入目录/文件级环，`server/shared` 仍零 import 到 `server/modules/**`）。
- `npx tsc --noEmit` 与 `npx tsc --noEmit -p server/tsconfig.json` 的错误**只有** `shared/asr/list/sensevoice-core/index.ts` 的两条 TS2307（`@falcon/sensevoice/node-production` 未在 `package.json` 声明、`node_modules/@falcon` 不存在），**无一条来自本任务文件**。
- 类型红**在 develop、不在本任务 `## Touches`**，owner 是 **`gap-ac332-typecheck-red-sensevoice-core-falcon-import`（status: ready）**；其修复（方案 A：`falcon-sensevoice.d.ts` + 惰性 import）已在分支 `cb9cbb8e2` 实现但尚未落地（该 worker 在 suite 阶段 exited-not-landed）。这属于 shared-lesson `fanin-baseline-ab-never-reruns-typecheck` 的形状：fan-in 的 baseline 从不重跑 typecheck ⇒ develop 一条 typecheck 红 ⇒ 本任务恒多出 `typecheck` 签名 ⇒ **重退原样复现、纯 exit 不是收口**。
- ⛔ 本任务内不改 tsconfig / 不加 d.ts / 不碰 package.json（越界且与 AC-332 重复；`quay-fanin-ts-typecheck-loader-not-found-fallback` 的 shim 不适用 —— 这里是真实 TS2307 而非 npx stub，绕过即「绿得空洞」）。
- 处置：**park `needs-human`**，并 `depends_on: gap-ac332-typecheck-red-sensevoice-core-falcon-import`。收口路径：owner 在 develop 上把 `shared/asr/list/sensevoice-core/index.ts` 的类型红修绿（落地 AC-332）后，把本任务 reset 回 `ready`，fan-in 即可通过 typecheck 并 ff（本任务自身判据届时无需任何改动）。
- 本轮 `task_check`：gate `execute->done` ok=true，acTotal=2 acChecked=2，dodTotal=2 dodChecked=2（本任务判据无条件成立，唯一缺的是外部类型图红）。