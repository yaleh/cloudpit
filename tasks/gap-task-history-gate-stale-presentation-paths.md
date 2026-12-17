---
id: gap-task-history-gate-stale-presentation-paths
title: "Task-history goal gate: repoint presentation checks after the
  quay-history split and taskHistoryReportModel rename"
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-500
---
## Proposal

AC-500's criterion is the aggregate goal gate `node scripts/task-history-goal-gate.mjs --ac AC-500`, which requires all four stages (AC-500 snapshot, AC-501 semantic, AC-502 claims, AC-503 Cockpit presentation) to be `supported`. Measured on develop `2aadc84d5` (2026-12-18): exit 1, aggregate `status: not-evaluated`, with reasons:

- missing server/modules/quay/task-history-report.service.ts
- missing server/modules/quay/task-history-report.routes.ts
- missing src/modules/quay/taskHistoryReport.ts
- missing server/modules/quay/tests/task-history-report.test.ts

The AC-500 snapshot stage itself is supported (`snapshotTests` exit 0, `replayByteIdentical` true, `stableSnapshotHash` true); the red comes from `evaluatePresentationStage()` failing closed on the `PRESENTATION_*` constants at `scripts/task-history-goal-gate.mjs:72-76`, which still spell pre-refactor paths. Two later refactors moved the targets without repointing the gate:

- `a31f8cfc4` renamed `src/modules/quay/taskHistoryReport.ts` → `taskHistoryReportModel.ts` (case-insensitive-filesystem disambiguation);
- `a1b2490ee` (landed by the done task `gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth`) extracted the task-history family into `server/modules/quay-history/`, moving `task-history-report.{service,routes,store,types,projection,json}.ts` and `tests/task-history-report.test.ts` there.

Why the earlier fix (THSR-004, done) did not hold: THSR-004 delivered and proved the presentation files at their then-current paths, and its AC-503 gate arm was green on 2026-12-14; the two refactors above changed those paths afterwards, and nothing pins the gate's path constants to the real files. The gate is path-literal, so a pure file move silently turns the guarantee false (fail-closed: not-evaluated).

Probe (corrected constants in a scratch copy beside the original, then deleted; the shared checkout was left untouched): `--ac AC-503` → `supported | all checks passed` (`scenarioOk` true, 3 checkpoints, report states `fresh/failed/stale`, focused tests exit 0), and `--ac AC-500` → `status: supported`, all four stages supported, exit 0. So repointing the four constants is sufficient; no behavior change is needed.

<!-- dedup-ref -->No open task (`todo`/`ready`/`needs-human`) claims `goal_ac: AC-500`; THSR-001 (AC-500) and THSR-004 (AC-503) are `done`, and `task-granularity-advice` on the planned Touches returned `peers: []` — no merge candidate, kept separate as an independent acceptance.

Plan of this leaf:

1. Repoint `PRESENTATION_SERVICE`, `PRESENTATION_ROUTE` and `PRESENTATION_SERVER_TEST` to `server/modules/quay-history/…`, and `PRESENTATION_CONTRACT` to `src/modules/quay/taskHistoryReportModel.ts`.
2. Add `scripts/task-history-goal-gate.test.mjs` pinning the regression: every presentation path constant resolves to a real file and the `--ac AC-503` stage exits 0; a negative arm copies the gate with one constant pointed at a nonexistent path and asserts exit 1 / `not-evaluated` (fail-closed preserved).
3. Re-run the aggregate and record the real outputs.

## AC

- [x] `node scripts/task-history-goal-gate.mjs --ac AC-500` exits 0, prints `"status": "supported"`, and every stage verdict under `evidence` (`AC-500`/`AC-501`/`AC-502`/`AC-503`) is `supported`.
- [x] The four presentation constants resolve to the post-split files: `server/modules/quay-history/task-history-report.service.ts`, `server/modules/quay-history/task-history-report.routes.ts`, `src/modules/quay/taskHistoryReportModel.ts`, `server/modules/quay-history/tests/task-history-report.test.ts` (stat/grep check; no stale `modules/quay/task-history-report.*` or `quay/taskHistoryReport.ts` path literal remains in the gate).
- [x] `node --test scripts/task-history-goal-gate.test.mjs` exits 0, including its negative arm: a scratch copy with one presentation constant pointed at a nonexistent path exits 1 with `status: not-evaluated`, proving the fail-closed arm still works.
- [x] `node scripts/task-history-goal-gate.mjs --ac AC-503` exits 0 (`status: supported`) — the stage whose missing-file reasons produced the AC-500 red.

## DoD

The shipped gate at the shared checkout exits 0 for both `--ac AC-503` and `--ac AC-500`; the new focused test proves both the real-path arm and the negative (missing file ⇒ not-evaluated) arm; the task body records the exact commands, exit codes and the gate's JSON statuses. The change is path constants plus the focused regression test only — no snapshot/semantic/claims logic changes — and the committed THSR-004 evidence and scenario readings still drive the presentation stage (no evidence regeneration and no loosening of the gate's checks).

## Touches

- tasks/gap-task-history-gate-stale-presentation-paths.md
- scripts/task-history-goal-gate.mjs
- scripts/task-history-goal-gate.test.mjs (new)

## ADR-007

该轴仍暗,理由:本任务只修正判据脚本内的文件路径常量并补一条回归测试，未改动 L_D/L_G 架构深轴所测量的运行时代码，故不冒充读数。

## 验证记录 (2026-12-18, implementation commit 3778d384d)

All commands run in the task worktree, whose `scripts/` and `docs/evidence/` are at develop `04151c553`.

- AC-500: `node scripts/task-history-goal-gate.mjs --ac AC-500 --json` → exit 0; `status: "supported"`, `supported: true`, `reasons: []`; evidence stage statuses `AC-500 supported`, `AC-501 supported`, `AC-502 supported`, `AC-503 supported`.
- AC-503: `node scripts/task-history-goal-gate.mjs --ac AC-503 --json` → exit 0; `status: "supported"`, `reasons: []`, `reportStates: ["fresh","failed","stale"]`, `checkpointCount: 3`, `mechanicalSeparated: true`, `judgmentCandidateCount: 2`, `evidenceTaskIds: ["task-alpha","task-beta"]`, `focusedTests.exit: 0`.
- Constants: exported `PRESENTATION_SERVICE`/`PRESENTATION_ROUTE`/`PRESENTATION_CONTRACT`/`PRESENTATION_SERVER_TEST` stat to real files at the post-split paths; the gate source contains no `'quay', 'task-history-report…` or `'taskHistoryReport.ts'` literal (asserted by the new test).
- Regression test: `node --test scripts/task-history-goal-gate.test.mjs` → exit 0; `tests 3`, `pass 3`, `fail 0`. Negative arm: scratch copy with `task-history-report.service.missing.ts` → exit 1, `status: "not-evaluated"`, reason `missing server/modules/quay-history/task-history-report.service.missing.ts`, then restored (scratch deleted).
- Sibling arms still green: `node --test scripts/task-history-report.test.mjs` → exit 0 (`pass 15`, `fail 0`, includes the AC-503 gate arm); `node --test scripts/task-history-validation.test.mjs` → exit 0 (`pass 16`, `fail 0`).

## Blocker

**2026-12-17T19:35:17.236Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M goals/AC-531-三个候选在冻结真实语音语料上完成同一套打分并按预注册门槛裁决.md
- run_id：wk-prod-anchor
- session_id：3e69f786-e050-4c63-bebf-ac165610dee4
