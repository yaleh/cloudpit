---
id: THSR-001
title: "Task-history report: provider snapshot and deterministic baseline"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-500
---
## Proposal

Add the first executable layer of the task-history comparison report: a read-only Quay provider adapter that automatically selects the configured time window, resolves explicit dependency closure, freezes normalized task inputs with stable hashes, and emits a deterministic mechanical baseline. Keep it independent of any model call or Cockpit UI so its inputs and replay behavior can be audited.

## Plan

Inspect the current Quay task ABI and native provider capabilities, then implement the narrowest read-only list/get or event-time support required. Define a versioned manifest containing query time, window, task IDs, normalized objects, content hashes, dependency closure, time-source metadata, read errors, and truncation. Add a deterministic baseline command and offline replay path. Exercise the repository's real task fixture set, including a repeated snapshot hash check, explicit dependency closure, no-event-time and truncation cases, and a test that proves task source files remain unchanged.

## AC

- [x] The command discovers eligible tasks without a hand-picked ID list and includes each selected task's explicit dependency closure.
- [x] Two reads of unchanged task content produce the same snapshot hash; replay from the frozen manifest produces the same baseline without rereading mutable tasks.
- [x] Baseline JSON includes status counts, labels, explicit dependencies, timestamp source, and explicit incomplete-input/read-error metadata where applicable.
- [x] Automated tests verify the task source remains read-only and cover missing history timestamps, truncation, and malformed/read-failed input.

## DoD

Provide the real CLI invocation and its output for the frozen 10-task comparison set, including the 9-done/1-needs-human baseline and the Agent Teams explicit dependency edge. Record the repeated snapshot hash and replay result, run focused tests with their exact commands, and preserve all task files byte-for-byte. The stage ships no model provider, semantic output, task-state writer, or Cockpit UI.

## Evidence

Worktree `task/THSR-001`, cut from develop `4465ff5c1`. Implementation commit `a6ad7556c`. Frozen inputs: `scripts/__fixtures__/task-history/frozen-10/`; committed evidence: `docs/evidence/THSR-001/{README.md,manifest.json,baseline.json}` (no worktree-absolute paths in the artifacts).

1. Real CLI invocation for the frozen 10-task comparison set:
   `node scripts/task-history-snapshot.mjs run --config scripts/__fixtures__/task-history/frozen-10/config.json --now 2026-12-14T00:00:00Z --out-dir docs/evidence/THSR-001`
   → `snapshotHash=sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0`, `rootTaskCount=10`, `taskCount=11`, `statusCounts={done:9,needs-human:1}`, `dependencyEdges=[codebuddy-agent-teams-default-off→codebuddy-agent-teams-observation-unattended, codebuddy-agent-teams-observation-unattended→codebuddy-agent-teams-process-wake-unattended]`. The Agent Teams explicit edge is present; the 11th task is the transitive `depends_on` closure of the 10 roots.
2. Repeated read of unchanged content: same config with `--now 2026-12-15T12:34:56Z` → `hashEqual=true`, `tasksEqual=true`; only `query.generatedAt` differs.
3. Offline replay: `node scripts/task-history-snapshot.mjs baseline --manifest docs/evidence/THSR-001/manifest.json --out /tmp/thsr-replay-baseline.json` then `cmp` against `docs/evidence/THSR-001/baseline.json` → byte-identical. `buildBaseline` has no filesystem access; the test renames the store away before replaying.
4. Focused tests: `node --test scripts/task-history-snapshot.test.mjs` → 7 pass / 0 fail (window discovery + transitive closure; missing history timestamps via mtime fallback/none; truncation; malformed/read-failed input; missing transition log; parser/config; read-only).
5. Read-only proof: `sha256sum scripts/__fixtures__/task-history/frozen-10/tasks/*.md` before/after → `diff` empty (`FIXTURE BYTES UNCHANGED`); `git status --porcelain tasks` before/after unchanged (`REAL TASKS UNCHANGED`). The test's `hashTree` arm asserts content SHA, size and mtime unchanged per file.
6. Live-store discovery spot check (same window-driven path): `--since 2026-12-12T04:00:00Z --until 2026-12-12T14:00:00Z --tasks-dir tasks --events <main-checkout>/.quay/task-status-events.jsonl` → `roots=23, closureAdded=0, tasks=23, readErrors=0, truncated=false`, `snapshotHash=sha256:a9d15e56814eeac7ecc28cf1dea405530d042fc895a414ee5dae0b3df305623c`. The dense live store is why the reproducible comparison set is frozen as a task-slice rather than a calendar slice.
7. Static: `npx tsc --noEmit -p scripts/tsconfig.json` exit 0; `npx oxlint scripts/task-history-snapshot.mjs scripts/task-history-snapshot.test.mjs` exit 0.
8. ABI note: `quay task list --json` / `quay task view --json` (0.35.0) project a task without `depends_on`, so the narrowest read-only support that yields the explicit closure is the native store's `tasks/<id>.md` frontmatter plus `.quay/task-status-events.jsonl`. Both are opened read-only; the only writes are the caller-named manifest/baseline outputs.
9. Scope boundary: no model provider, no semantic output, no task-state writer, no Cockpit UI.

该轴仍暗,理由:本任务只新增只读 task-history 快照/基线 CLI 与离线 replay，不改 provider 调用面或 goal 判据，因此不产生可量化的 L_D/L_G 深轴读数。

## Touches

- tasks/THSR-001.md
- scripts/task-history-snapshot.mjs (new)
- scripts/task-history-snapshot.test.mjs (new)
- scripts/__fixtures__/task-history/frozen-10/ (new)
- docs/evidence/THSR-001/ (new)
