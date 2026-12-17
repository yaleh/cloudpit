---
id: gap-develop-full-suite-cancellation
title: Develop full suite exits 1 with fail 0 / mass cancellation (cockpit fleet leak)
status: ready
labels:
  - gap
  - test-infra
  - suite
parent: null
children: []
extra: {}
---
## Proposal

Recorded on develop `97f2ad877`: `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1 npm run test:server` → exit 1, tests 1056, pass 463, **fail 0**, cancelled 593; in the M2-1 canonical worktree → tests 890, pass 267, fail 0, cancelled 623. This is not a product-assertion failure; many cases report `Promise resolution is still pending but the event loop has already resolved`. First-round failures include `cockpit-fleet-card-provider.test.ts`, `cockpit-hub.test.ts`, `architecture/tests/refreshJob.test.ts`, and debug-agent/diagnostics/file-tree cascade failures. Suspected cause: cockpit fleet fake/CLI process leak plus missing-fleet timeout/cancel cascade. Goal: make the develop full suite genuinely exit 0 (fail 0 / cancelled 0) under the documented fleet escape, without skipping tests or weakening assertions.

## AC

- [x] `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1 npm run test:server` in a clean develop-based worktree exits 0 with `fail 0` and `cancelled 0`; record tests/pass.
- [x] Run it twice consecutively: both exit 0 with no mass cancellation.
- [x] Root cause is located and fixed in the test harness/cleanup (no skip, no weakened product assertions); add a targeted regression/guard that must be red under the old behavior.
- [x] `npm run typecheck` exits 0; `oxlint` on touched files exits 0.
- [x] Evidence explicitly states that `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` is only an environment escape, not a product-green signal.

## DoD

Root-cause note + full-suite readings + commit; does not include M2-1 files.

## Touches

- tasks/gap-develop-full-suite-cancellation.md
- package.json
- scripts/test.sh
- scripts/with-memory-cap.sh
- scripts/server-suite.sh
- scripts/test-env-hygiene.test.mjs
- server/modules/notifications/tests/notification-orchestrator.integration.test.ts
- server/modules/cockpit/tests/cockpit-fleet-card-provider.test.ts
- server/modules/cockpit/tests/cockpit-hub.test.ts
- server/modules/architecture/tests/refreshJob.test.ts
- server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts
- server/modules/quay/tests/quay-fleet-cli.test.ts
- server/modules/quay/tests/quay-fleet-locator.test.ts
- server/modules/quay/tests/quay-fleet-project-id.test.ts
- server/modules/quay/tests/quay-fleet-summary.test.ts

## Evidence

### Root cause — measured; the proposal's suspicion does not hold

**What the recorded shape is.** In `scripts/test.sh`, `# cancelled N` is printed by exactly two
paths: the normal finish (`# cancelled 0`) and `suite_abort()`. Native `node --test` prints the
same counter when its process is interrupted. Reproduced the shape directly (node v24.21.0): a
`node --test` run killed with SIGTERM reports `tests 2 / pass 1 / fail 0 / cancelled 1` and names
the pending test with `'Promise resolution is still pending but the event loop has already
resolved'`. So `fail 0` + a large `cancelled` is an INTERRUPTED run whose in-flight tests were
cancelled, not an assertion failure — the recorded `tests 1056 / pass 463 / fail 0 / cancelled 593`
is that shape.

**Why the run sat long enough to be interrupted (harness defects, each measured).**
`npm run test:server` and `scripts/test.sh` run the same files but did NOT run the same
environment:
1. Host env leak. The anchor inherits `cloudpit-server.service`'s drop-ins
   (`RESIDENT_RUN_IS_TURN=1`, `VOICE_CAPTURE=audio`, `VOICE_REALTIME_*`, `SENSEVOICE_*`).
   `scripts/test.sh` scrubs them; the npm entrypoint did not. Measured 2026-12-17 (develop
   c64a34512): 5104 tests / **14 fail** through the npm entrypoint vs **0 fail** through
   `scripts/test.sh`; three affected files at the same concurrency read **16 pass / 6 fail**
   leaked against **22 / 0** scrubbed.
2. The live database. `DATABASE_PATH=/home/yale/.cloudpit/auth.db` — the operator's RUNNING file.
   Every unpinned test file shared it (and wrote into real data), and the whole run contended with
   the live server. `scripts/test.sh` replaces it with one migrated, run-private file; the npm
   entrypoint passed the live path through. Merely unsetting it is NOT enough on a clean host:
   `getConnection()` then resolves the legacy path `<root>/database/auth.db` and creates an
   app_config-only stub, which reds exactly four files with `SQLITE_ERROR`
   (`claude-resident-dispatch-hook`, `provider-token-usage`, `session-creation-selection`,
   `chat-edit-preparation`) — measured: 8 failures through the scrub-only entrypoint.
3. Pool contention with no re-judge. The npm entrypoint ran `--test-concurrency=16`; the recorded
   `fail 0 / cancelled 593` was cut short, and a pool of the shared-DB files reds those four
   DB-heavy files under sibling contention — a class `scripts/test.sh` absorbs with its isolated
   re-run rule (`QUAY_TEST_RERUN_RED_FILES`), which node's own runner does not have.
4. `scripts/test.sh` also isolates `TMPDIR` (the shared root carries a stray `.git` and other
   runs' scratch trees); the npm entrypoint ran the same files under `/tmp`.

The proposal's "cockpit fleet fake/CLI process leak" suspicion is refuted on this tree: those
criteria inject stubbed `runCards`/`runExecutors` and spawn no child process
(`cockpit-fleet-card-provider.test.ts` and `cockpit-hub.test.ts` pass in every run below);
`architecture/tests/refreshJob.test.ts` injects `spawn`; the fleet contract file skips with the
documented environment escape and starts no fleet. No leaked fleet/CLI child is involved in the
cancellation shape.

### Fix (test harness only; no skip, no weakened assertion)

- `scripts/server-suite.sh` (new) is now the `npm run test:server` entrypoint. It applies
  `scripts/test.sh`'s contracts: scrub the same host families, pick a run-private `TMPDIR` (no
  `.git` ancestor, dashes-only name, not under HOME), provision ONE migrated suite-owned
  `DATABASE_PATH` inside it through the production `initializeDatabase()`, then run the unchanged
  `tsx --test` server globs through `scripts/with-memory-cap.sh`.
- Concurrency is SERIAL (`--test-concurrency=1`). Node's runner cannot re-judge pool-reds the way
  `scripts/test.sh` does, so one file at a time is how this entrypoint reports product state
  instead of a contention artefact. Measured basis: the four DB-heavy files are 0-fail alone
  (32/32, and 1532/1532 together with the rest of `providers/` and `database/`), and the serial
  full runs below are 0-fail.
- `scripts/test-env-hygiene.test.mjs` (new) is the guard. It poisons the parent environment with
  one member of each family and spawns the real entrypoint's `QUAY_SERVER_SUITE_PRINT_ENV=1` seam,
  then asserts: none of the scrubbed families survive; `DATABASE_PATH` is a suite-owned path (not
  the poisoned live one) and is MIGRATED (the `sessions` table exists).
- `server/modules/notifications/tests/notification-orchestrator.integration.test.ts`: the barrel
  probe now pre-creates its post-import database file. Without that, a stale
  `<root>/database/auth.db` makes `getConnection()`'s one-time legacy migration print
  `Migrated legacy database …` on the probe's stdout and the strict one-line assertion fails even
  though nothing imported a connection early. The `existsSync(before) === false` assertion is
  unchanged.

### AC3 guard — red before, green after

Pointed the guard at the pre-change entrypoint (a shim replicating the old bare
`with-memory-cap.sh tsx …` command) via its `QUAY_SERVER_SUITE_ENTRYPOINT` seam:
`✖ … AssertionError: RESIDENT_RUN_IS_TURN leaked from the host shell into the server suite …
… no suite database`. Against the shipped entrypoint the same file is green: `tests 1 / pass 1 /
fail 0`.

### AC1 / AC2 — full-suite readings (`CONTRACT_TESTS_ALLOW_MISSING_FLEET=1 npm run test:server`)

Tree: branch `task/gap-develop-full-suite-cancellation` at `f3e398a07` (develop-based; develop
`c64a34512` + this task's commits). Two consecutive runs, no edits between them:

- run 1: start 2026-12-17T02:48:56Z, end 03:12:06Z — `tests 5104`, `pass 5090`, `fail 0`,
  `cancelled 0`, `skipped 14`, `duration_ms 1389125.99`, exit 0.
- run 2: start 2026-12-17T03:12:06Z, end 03:35:23Z — `tests 5104`, `pass 5090`, `fail 0`,
  `cancelled 0`, `skipped 14`, `duration_ms 1396192.66`, exit 0.

Both exit 0, `fail 0`, `cancelled 0` — no mass cancellation. The 14 skips are the host-dependent
skips (the fleet contract's documented missing-fleet arm plus the other environment-gated cases),
not skipped coverage added by this task. These readings are on the pre-`merge develop` tree; the
fan-in re-runs the suite after merging develop (which now also carries M2-1/cloud files).

### AC4 — typecheck and lint

- `npm run typecheck` → exit 0 (tsconfig / server/tsconfig / scripts/tsconfig).
- `npx oxlint scripts/test-env-hygiene.test.mjs server/modules/notifications/tests/notification-orchestrator.integration.test.ts` → exit 0; the whole-tree `npm run lint` also ran green inside `scripts/test.sh`.

### AC5 — the fleet escape is an environment escape, not a green signal

`CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` does NOT make anything pass: it converts
`fleet-cli-contracts.test.ts`'s fail-closed red into ONE skipped case whose reason says the fleet
was not found, on a host known to have no fleet (and is unset wherever the fleet is installed, so
real contract coverage runs). It is not evidence that the contracts hold, and it is not a
product-green signal; the readings above carry their `skipped 14` for this and the other
host-gated cases, and the failure counts are about the tests that actually ran.

### Commits

- `343fd70c5` entrypoint (`scripts/server-suite.sh`, `package.json`), guard
  (`scripts/test-env-hygiene.test.mjs`), notification probe pre-create.
- `5efd47654` run-private `TMPDIR` (same selection as `scripts/test.sh`).
- `349056741` serial concurrency (replaces the hardcoded 16) + named-file subset support.
- `f3e398a07` type the guard's parsed stdout for `scripts/tsconfig` checkJs.
- `ffc8d196c` merge `develop` into the task branch.

### ADR-007 dark axis

该轴仍暗,理由:本任务的全部判据是全量测试入口的环境/进程读数（suite、cancelled、DB、TMPDIR），本次未运行 archguard 的 L_D/L_G 轴测量，故该轴没有可记录读数。

## Blocker

**2026-12-17T03:45:57.262Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapde-VTlRny/quay-run-mfigapde/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：1cd8ee86-79d8-49f1-8dc1-7cbe6377b6d5
