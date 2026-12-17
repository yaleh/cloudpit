---
id: gap-m2-2-cloudflared-manager
title: "M2-2: cloudflared manager + disconnect"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Manage the local cloudflared process: resolve the pinned platform binary, verify its checksum, start `cloudflared --no-autoupdate tunnel run` with the tunnel token supplied via environment or a credentials file (never argv), capture logs with secret redaction, restart on crash with backoff, and stop cleanly. The stop path sends the best-effort `POST /instances/{id}/disconnect` (204); a failed disconnect must not block local shutdown. It must not expose tunnelToken or instanceSecret in argv, logs, or UI.

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-manager.test.ts` exits 0 using a fake binary; covers start, crash/restart, stop, and idempotent stop.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-binary.test.ts` exits 0; covers platform selection, checksum mismatch rejection, and pinned version.
- [x] The tunnel token is not present in child argv or logs; a scan of captured argv/logs for the token returns empty.
- [x] Best-effort disconnect: a failing/204 endpoint does not throw or block shutdown.

## DoD

Tests green; no secret in argv/logs; `npm run typecheck` exits 0; fake binary fixtures are deterministic.

## Touches

- tasks/gap-m2-2-cloudflared-manager.md
- server/modules/cloud/cloudflared-manager.service.ts (new)
- server/modules/cloud/cloudflared-binary.service.ts (new)
- server/modules/cloud/cloudflared-disconnect.service.ts (new)
- server/modules/cloud/tests/cloudflared-manager.test.ts (new)
- server/modules/cloud/tests/cloudflared-binary.test.ts (new)
- server/modules/cloud/index.ts (new)
- server/cloud-wiring.ts (new)
- scripts/suite-duration-baseline.tsv
- server/shared/tests/cloudpit-goal-exit-gate.test.ts (recorded change: register modules/cloud)
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json (recorded change: register modules/cloud)

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## Evidence

- Implementation commit `ee79b4ba1` on `task/gap-m2-2-cloudflared-manager` (worktree `/data/home/yale/work/claudecodeui-worktrees/gap-m2-2-cloudflared-manager`): binary resolver, disconnect helper, manager, barrel, root seam, the two criterion files, the two recorded-change files and the duration-baseline rows.
- Pinned binary provenance: `CLOUDFLARED_PINNED_VERSION = 2026.12.1`. SHA-256 values were read from the official GitHub release assets on 2026-12-17: `cloudflared-linux-amd64` (40695836 bytes), `cloudflared-linux-arm64` (38052691), `cloudflared-windows-amd64.exe` (55949712); for darwin the release asset is a `.tgz`, so `releaseAssetSha256` is the archive hash and `executableSha256` is the `cloudflared` executable after extraction (`cloudflared-darwin-amd64.tgz` 74334170…, `cloudflared-darwin-arm64.tgz` 872ccacd…). No real binary is downloaded or executed by the tests; the resolver reads and hashes the file at `<rootDir>/<version>/<executableName>` (default `~/.cloudpit/bin/cloudflared`, override `CLOUDFLARED_BINARY_ROOT`).
- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-manager.test.ts` → `tests 8 / pass 8 / fail 0`, exit 0. Cases: start with a fake binary; two crash exits restarted with backoff (starts 1/2/3, `restarts=2`, final child ready); stop sends SIGTERM and logs it; second `stop()` resolves without a second disconnect; credentials-file mode argv keeps only the path and `tokenInEnv=false`; double `start()` spawns once; `stop()` before `start()` is a no-op with no disconnect; disconnect 500 / thrown / never-settling arms. The fake binary is written per test into a fresh `mkdtemp` dir, records its own argv, echoes the token it receives (raw positive control), crashes a configured number of times, then waits for SIGTERM — deterministic, no wall-clock assertion beyond readiness polling.
- AC2: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/cloudflared-binary.test.ts` → `tests 4 / pass 4 / fail 0`, exit 0. Cases: pinned-version manifest shape (version `2026.12.1`; unique `{linux,darwin,win32}×{x64,arm64}` set; windows `.exe`; darwin `.tgz` asset); platform selection returns the matching pin's path/asset/hash for linux x64, darwin arm64 and win32 x64 and rejects ia32/freebsd as `unsupported-platform`; a wrong expected hash throws `checksum-mismatch` naming both hashes while the same bytes with the real hash resolve (positive control); a missing file throws `binary-missing`.
- AC3: the fake binary's `argv.jsonl` records exactly `--no-autoupdate tunnel run` (and `--no-autoupdate tunnel --credentials-file <path> run` in file mode) with `tokenInEnv=true`; no argv element contains the token. Its raw output file contains the token (`fake-cloudflared … token=<token>`), proving the manager received and processed the line; the manager's captured logs contain `[REDACTED]` and contain neither the tunnel token nor the instance secret. The disconnect Authorization header carries the secret, while the URL and body do not.
- AC4: a 204 endpoint yields `lastDisconnect={ok:true,status:204}`; a 500 endpoint yields `{ok:false,status:500}`; a thrown error yields `{ok:false,error}` with the instance secret redacted; a fetch that never settles is bounded by the 100 ms timeout (`timed out after 100 ms`) and `stop()` resolves in 129 ms. In every arm the child's SIGTERM handler ran before `stop()` resolved (local shutdown is never blocked by the report).
- DoD: `npm run typecheck` → exit 0 (root + server + scripts). `npx oxlint server/modules/cloud server/cloud-wiring.ts server/shared/tests/cloudpit-goal-exit-gate.test.ts` → exit 0. Structural criteria in the worktree: `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `cloudpit-goal-exit-gate.test.ts` → 28 pass / 0 fail, exit 0; `quay-test-script.test.ts` (duration baseline AC7) → 20 pass / 0 fail, exit 0. All new non-test files are ≤257 lines. The new `modules/cloud` directory is a leaf (own files + node builtins only; the root seam imports it one-way), so the cycle-budget manifest is unchanged and the goal-exit-gate recorded change registers it in both the source pin and the JSON.
- Duration baseline: `node scripts/reseal-change-impact-pins.mjs --test server/modules/cloud/tests/cloudflared-manager.test.ts --test server/modules/cloud/tests/cloudflared-binary.test.ts --task gap-m2-2-cloudflared-manager --date 2026-12-17 --duration-ms 1500` appended the two blocks (coverage 90.09%, floor 90%).
- Pre-merge `registry-bare-filename-scan --check --root <worktree>` → exit 1, `known-sample supervisor-bus-identity.sh not found by scan`. The IDENTICAL reading (exit 1) comes from the pristine develop main checkout because the carrier `plugin/scripts/quay-deliver.ts` does not exist in this workspace: the known not-applicable reading for a non-quay-shaped root, not a bare-pin introduced by this task. No carrier was fabricated. After merging develop, `anti-drift-touches-check --task gap-m2-2-cloudflared-manager --merge-target develop` → `ANTI-DRIFT OK: 10 actual file(s), all within declared Touches (11 glob(s))`, exit 0.
- 2026-12-17 continuation round (after the exited-not-landed suite red): merged latest `develop` (`df4faebe6`) into the branch — 5 conflicts resolved as semantic unions. `server/cloud-wiring.ts` and `server/modules/cloud/index.ts` keep BOTH surfaces (M2-2 cloudflared + M2-1 connector client); `CONNECTOR_API_VERSION`/`CONNECTOR_VERSION_HEADER` are re-exported once from the canonical `connector-contract.types.ts` so the barrel has no duplicate export. `scripts/suite-duration-baseline.tsv` keeps both sides' appended rows; `cloudpit-goal-exit-gate.test.ts` keeps both RECORDED CHANGE comment blocks over the single `modules/cloud` entry; `cloudpit-goal-exit-gate.baseline.json` keeps one merged `note` carrying both the M2-1 and M2-2 sentences. Post-merge re-verification in the worktree: `npm run typecheck` → exit 0; cloudflared-manager.test.ts → 8 pass / 0 fail; cloudflared-binary.test.ts → 4 pass / 0 fail; cloudpit-goal-exit-gate.test.ts → 3 pass; architecture-ratchet.test.ts → 9 pass; server-import-cycle-budget.test.ts → 16 pass; quay-test-script.test.ts → 20 pass. `anti-drift-touches-check` → OK (10 actual files within 11 declared globs), exit 0. `registry-bare-filename-scan --check` → exit 1 with the same known-sample message on the pristine develop checkout (`plugin/scripts/quay-deliver.ts` absent) — not-applicable, carrier not fabricated.
- The prior suite red named five files that are UNRELATED to this delta and are longstanding develop-wide reds: `.quay/worker-outcome.jsonl` flake aggregation shows `session-filter-realdata.test.ts` red in 19 rounds, `fleet-cli-contracts.test.ts` 25, `session-rename-writeback.test.ts` 20, `voice-realtime-omission-fill-params-source.test.ts` 18, `session-synchronizer-exclusions.test.ts` 18; `.quay/develop-red-set.json` reads `state=reds`, `consecutiveNonClean=18`. All five were re-run STANDALONE in this worktree (normal HOME) and exit 0. Their suite-red shape is the isolated suite HOME (`/tmp/quay-suite-*/…/home`) lacking `.cloudcli/auth.db`, `.quay-fleet/bin/quay-fleet` and `.cloudcli/voice-realtime-log`; the A/B verdict reads them as `changed-assertion` because the `not ok` detail text (the only signature text for file-level TAP rows) embeds per-run tmp paths. No file outside this task's Touches was changed to mask them.

## ADR-007

L_G server-import-cycle-budget: cycles=0 files=947 staticEdges=3856 dynamicEdges=7
L_D architecture-lineBudget: total=314310 pinned=314310 newFileLimit=260

## Blocker

**2026-12-17T02:12:12.400Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapm2-Y22cAp/quay-run-mfigapm2/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：7473ea76-a2d1-4a8d-9901-f577d1ace590
