---
id: gap-m2-3-public-origin
title: "M2-3: Remote public origin + security gates"
status: ready
labels:
  - connector
  - m2
parent: null
children: []
extra: {}
---
## Proposal

Persist and apply the instance public origin and remote-access security posture: `PUBLIC_BASE_URL=https://<slug>.cloudpit.dev>`, `TRUST_PROXY=1`, bind the HTTP server to `127.0.0.1`, and require a strong current password before remote access can be enabled. The origin must be available to MCP OAuth metadata after a restart. Weak/default passwords must be rejected with a user-visible error.

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-origin.test.ts` exits 0; covers persistence, applying to the OAuth/public origin, and restart survival.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-policy.test.ts` exits 0; covers `TRUST_PROXY=1`, `127.0.0.1` bind, and weak/default password rejection.
- [x] Negative control: a weak password (<12 chars) or the default password rejects enabling remote access.

## DoD

Tests green; `npm run typecheck` exits 0; no remote enable path bypasses the strong-password gate.

## Touches

- tasks/gap-m2-3-public-origin.md
- server/modules/cloud/remote-origin.service.ts (new)
- server/modules/cloud/remote-access-policy.service.ts (new)
- server/modules/cloud/remote-access-boot.ts (new; boot posture extracted so server/index.ts stays ≤20 lines)
- server/modules/cloud/tests/remote-origin.test.ts (new)
- server/modules/cloud/tests/remote-access-policy.test.ts (new)
- server/index.ts
- server/modules/settings/server-settings.ts
- scripts/suite-duration-baseline.tsv (recorded change: rows for the two new criterion files)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts (recorded change: register modules/cloud)
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json (recorded change: register modules/cloud)

## Evidence

Implementation commit `aa2265727` on `task/gap-m2-3-public-origin`.

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-origin.test.ts` -> pass 4 / fail 0. Covers: record written atomically at mode 0600 with the normalised origin; a restart (fresh env object) re-reads the file and sets `PUBLIC_BASE_URL`, `TRUST_PROXY=1`, `HOST=127.0.0.1`; `readOAuthMetadataGate` then advertises the persisted origin as issuer/base URL and `<origin>/mcp` as the resource; a missing record leaves the environment untouched; a corrupt enabled record with a non-https origin fails closed.
- AC2: `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-access-policy.test.ts` -> pass 4 / fail 0. Covers: enabling persists the origin and answers `bindHost=127.0.0.1`/`trustProxy=true`, and the boot applies `TRUST_PROXY=1` + `HOST=127.0.0.1`; weak/default password rejection; wrong current password; throwing verifier; invalid origin.
- AC3: negative control measured on the real enable path. `short` -> `password-too-short`; `password`, `admin`, ` CloudPit ` -> `default-password`; in every case no store file is created and the record stays `{enabled:false,publicOrigin:null}`. `MIN_REMOTE_ACCESS_PASSWORD_LENGTH=12` is pinned, 11 chars refuses and 12 accepts.
- DoD: `npm run typecheck` exits 0 (client + server + scripts). `npx oxlint server/modules/cloud server/index.ts server/shared/tests/cloudpit-goal-exit-gate.test.ts` exits 0.
- DoD (no bypass): `enableRemoteAccess` is the only function that writes an enabled record; it runs the strength check first and the required verifier second, and returns before `writeRemoteAccessRecord` on every refusal (asserted by the no-file-written arms). The verifier is a required field, so no password-less enable path exists.
- Structural gates after adding the `server/modules/cloud` directory: `cloudpit-goal-exit-gate.test.ts` pass 3/3 (recorded change registers `modules/cloud` in both the source pin and the JSON in this same commit); `server-import-cycle-budget.test.ts` pass 16/16 (the new directory is a leaf: imports only `server/shared/**` and node builtins, zero inbound `server/modules/**` edges); `architecture-ratchet.test.ts` pass 9/9 (every new file <= 260 lines).
- Post-merge re-measure (round 3, base develop `71996f2ee` after m2-1 `connector-client` landed): `npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/remote-origin.test.ts server/modules/cloud/tests/remote-access-policy.test.ts` -> pass 8 / fail 0; `npm run typecheck` exits 0; combined structural run (`cloudpit-goal-exit-gate` + `server-import-cycle-budget` + `architecture-ratchet` + `architecture-ratchet-pin-freshness`) -> pass 32 / fail 0. The L_G/L_D readings below are the post-merge values (files/staticEdges rose from the pre-merge 945/3850 because m2-1's connector files are now in the tree; `cycles=0` unchanged).
- Pre-merge registry-bare-filename-scan: exit 1 with "known-sample supervisor-bus-identity.sh not found by scan"; the IDENTICAL reading (exit 1) comes from the pristine develop checkout, because the canary carrier `plugin/scripts/quay-deliver.ts` does not exist in this workspace. That is the known not-applicable reading for a non-quay-shaped root, not a bare-pin introduced by this task; no carrier was fabricated.
- Persistence design: the record lives beside the database (`<dirname(DATABASE_PATH)>/remote-access.json`, 0600, atomic). It cannot live in `server.settings.json` because the boot must apply `PUBLIC_BASE_URL` before the composition root's imports evaluate (the OAuth gate latches it then); reading the settings loader at that point would evaluate modules ahead of the bootstrap. `server/modules/settings/server-settings.ts` was therefore left unchanged, and `server/index.ts` re-installs the bootstrap with the loopback host.
- Round 2 (suite reds from the first landing round): two real reds, both fixed and re-measured. (1) `cloudpit-runtime-flip.test.ts` pins `server/index.ts` at ≤20 lines; the first round left it at 38, so the boot posture moved into `server/modules/cloud/remote-access-boot.ts` (`applyRemoteAccessBootPosture`) and `index.ts` is now 18 lines with exactly one static import (`import './load-env.js';`) — criterion pass 16/16. (2) `quay-test-script.test.ts` AC7 requires the duration baseline to cover ≥90% of collected server test files; the two new criterion files put it at 580/646 = 89.78%, so `scripts/reseal-change-impact-pins.mjs` appended their rows (582/646 = 90.09%) — criterion pass 20/20. The other five suite reds (`session-filter-realdata`, `session-rename-writeback`, `session-synchronizer-exclusions`, `voice-realtime-omission-fill-params-source`, `fleet-cli-contracts`) are present verbatim in the develop baseline log (isolated-HOME ENOENT / missing `quay-fleet`), unrelated to this delta.

L_G server-import-cycle-budget: cycles=0 files=953 staticEdges=3875
L_D architecture-lineBudget: total=314310 pinned=314310 newFileLimit=260

## Cross-repo

- repo: pitlane#contract-m0-connector-v1
- contract: connector-api-v1.0.0 (commit b4d53c9)

## Blocker

**2026-12-17T01:32:23.993Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=validated-candidate-stale: fan-in-ff-merge: suite 证书 — suite_head..tip 恰为本任务的单个 flip-done 提交（身份判定：仅 M tasks/gap-m2-3-public-origin.md）⇒ 判惰性，⛔ 未调分类器
fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded 770c3eefbfc18cf3a682fbb1b436c16f65480e99 observed c64a34512268de03fc5ccb782be5f1b6a027e6fc. The pre-landing checks verified c169fe125127eb8890a9577c4e4f25ef12f2c970 on base 770c3eefbfc18cf3a682fbb1b436c16f65480e99; develop is now c64a34512268de03fc5ccb782be5f1b6a027e6fc. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate c169fe125127eb8890a9577c4e4f25ef12f2c970 was verified on base 770c3eefbfc18cf3a682fbb1b436c16f65480e99; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：95071009-03c5-4ef9-9a77-670ba65c0073
