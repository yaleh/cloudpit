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

- [ ] `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1 npm run test:server` in a clean develop-based worktree exits 0 with `fail 0` and `cancelled 0`; record tests/pass.
- [ ] Run it twice consecutively: both exit 0 with no mass cancellation.
- [ ] Root cause is located and fixed in the test harness/cleanup (no skip, no weakened product assertions); add a targeted regression/guard that must be red under the old behavior.
- [ ] `npm run typecheck` exits 0; `oxlint` on touched files exits 0.
- [ ] Evidence explicitly states that `CONTRACT_TESTS_ALLOW_MISSING_FLEET=1` is only an environment escape, not a product-green signal.

## DoD

Root-cause note + full-suite readings + commit; does not include M2-1 files.

## Touches

- tasks/gap-develop-full-suite-cancellation.md
- scripts/test.sh
- scripts/with-memory-cap.sh
- server/modules/cockpit/tests/cockpit-fleet-card-provider.test.ts
- server/modules/cockpit/tests/cockpit-hub.test.ts
- server/modules/architecture/tests/refreshJob.test.ts
- server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts
- server/modules/quay/tests/quay-fleet-cli.test.ts
- server/modules/quay/tests/quay-fleet-locator.test.ts
- server/modules/quay/tests/quay-fleet-project-id.test.ts
- server/modules/quay/tests/quay-fleet-summary.test.ts