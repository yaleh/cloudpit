---
id: gap-routine-architecture-analysis-dup-check-installed-seam
title: "architecture-analysis: `checkInstalled()` is duplicated verbatim in the
  Codex and Cursor auth providers (`codex-auth.provider.ts:22`,
  `cursor-auth.provider.ts:17`), differing only "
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
`checkInstalled()` is duplicated verbatim in the Codex and Cursor auth providers (`codex-auth.provider.ts:22`, `cursor-auth.provider.ts:17`), differing only by the CLI binary name, so the spawn/timeout policy is edited twice.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795780166272` · ts `2026-11-27T11:49:26.272Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`checkInstalled`
- 涉及文件：
- `server/modules/providers/list/codex/codex-auth.provider.ts:22`
- `server/modules/providers/list/cursor/cursor-auth.provider.ts:17`
- kind：`duplication`
- verdict：`real-duplication`

## Requested action
Extract `checkCliInstalled(bin)` into the providers shared layer and call it with 'codex'/'cursor-agent'; AC: one declaration remains and both provider auth suites pass.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-27T11:49:26.272Z

## Disposition
修掉（duplication removal），不是「已有机制在管」。

- 唯一的声明：`server/shared/utils/process.ts:22` `export function checkCliInstalled(command: string): boolean`，经 `server/shared/utils/index.ts` 的 `export * from './process.js'` 由 `server/shared/utils.ts` barrel 暴露（back-and-end 规范：两处以上使用的 helper 归 `server/shared/utils`；root utils.ts 被 exit-gate 钉在 116 行，故落 `utils/` 子文件，不动 root 行数）。
- Codex 调用 `checkCliInstalled('codex')`，Cursor 调用 `checkCliInstalled('cursor-agent')`；两文件里的 private `checkInstalled()` 已删除（`git grep 'checkInstalled\|spawn.sync' -- codex-auth.provider.ts cursor-auth.provider.ts` 无输出）。
- 语义说明（诚实记录）：原私有实现的 `try { spawn.sync(...); return true } catch { return false }` 在 cross-spawn 下恒为 true —— cross-spawn 对不存在的可执行文件返回 `{ status: null, error: ENOENT }` 而不是 throw。共享探针改为读结果 `!result.error && result.status === 0`，与 OpenCode 既有策略一致；这是本次复核顺带修掉的真 bug，并新增 provider 正/负两臂测试钉住。
- 实测（worktree `gap-routine-architecture-analysis-dup-check-installed-seam`，merge develop 前）：
  - `server/shared/tests/cli-installed.test.ts`：2 pass（正臂 = runner 的 node；负臂 = 不存在的命令，不 throw）。
  - `server/modules/providers/tests/provider-auth-cli-installed.test.ts`：4 pass（Codex/Cursor × installed true/false，受控 PATH+HOME）。
  - `server/modules/providers/tests/claude-auth.test.ts`：8 pass（既有 auth 套件，barrel 未回归）。
  - `architecture-ratchet` + `cloudpit-goal-exit-gate`：9 pass；utils arm `116 → 116`（未改 root utils.ts），directory arm 仍在 frozen baseline 内。
  - `server-import-cycle-budget`：14 pass；目录 `sccs=[]`，file-SCC 与基线逐成员一致，未新增边。
  - server `tsc --noEmit`：仅剩 develop 既有 `shared/asr/list/sensevoice-core/index.ts` 的 `@falcon/sensevoice/node-production` 报错（`gap-ac332-typecheck-red-sensevoice-core-falcon-import` 跟踪中），改动文件零报错。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-check-installed-seam`（routine `architecture-analysis`，runId `architecture-analysis-1795780166272`）所描述的问题被复核并处置
  证据：见 `## Disposition` —— 复核确认为 real-duplication；抽取 `server/shared/utils/process.ts:checkCliInstalled`，两个 provider 各调用一次，私有 `checkInstalled()` 声明从两文件移除（全仓该 spawn/timeout 策略只剩声明 1 处）。
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案
  证据：已修掉，并附可复跑读数：helper 2 pass、provider auth 4 pass、既有 claude-auth 8 pass、架构棘轮 + exit-gate 9 pass、import-cycle 14 pass、typecheck delta 仅有既有 sensevoice 红。

## DoD
- [x] 上面的判据实跑通过
  证据：`cli-installed.test.ts`(2) + `provider-auth-cli-installed.test.ts`(4) + `claude-auth.test.ts`(8) + `architecture-ratchet.test.ts`/`cloudpit-goal-exit-gate.test.ts`(9) + `server-import-cycle-budget.test.ts`(14) 均在 worktree 实跑通过。
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑
  证据：实现与验证由本任务的派发链 worker 执行，例程只机械立案（finding 载体见 `## Finding`）。

## Touches
- `server/modules/providers/list/codex/codex-auth.provider.ts`
- `server/modules/providers/list/cursor/cursor-auth.provider.ts`
- `server/shared/utils/process.ts`
- `server/shared/utils/index.ts`
- `server/shared/tests/cli-installed.test.ts`
- `server/modules/providers/tests/provider-auth-cli-installed.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-check-installed-seam.md`

## ADR-007 dark axis
- 该轴仍暗,理由:本任务只做去重抽取，未在会话内跑 archguard 的 L_D/L_G 读数；跨包环由 server-import-cycle-budget 判据实测（目录 sccs=[]、file-SCC 与基线逐成员一致），未新增边。

## Blocker

**2026-11-29T11:31:01.710Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=typecheck: fan-in-ts-typecheck-gate: task gap-routine-architecture-analysis-dup-check-installed-seam — Touches cover new/moved .ts files (3); type graph changed
fan-in-ts-typecheck-gate: running ts-typecheck gate in worktree /data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-check-installed-seam...
fan-in-ts-typecheck-gate: command [FALLBACK (loader-not-found)]: npx tsc --noEmit
fan-in-ts-typecheck-gate: typecheck RED — BLOCKED (exit 1); do NOT fan in on scoped-green alone
fan-in-ts-typecheck-gate: last lines:
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
- run_id：wk-prod-anchor
- session_id：a3b06bd2-35a6-4696-ba70-2a0082d58932
