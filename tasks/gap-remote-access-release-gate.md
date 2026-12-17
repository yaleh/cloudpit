---
id: gap-remote-access-release-gate
title: Remote Access connector release gate：cut tag + real dev-hub E2E + Pitlane
  AC-007 write-back
status: needs-human
labels:
  - connector
  - m2
  - remote-access
  - release
parent: null
children: []
extra: {}
depends_on:
  - gap-remote-access-server-surface
  - gap-remote-access-connector-cli
---
## Proposal

This task carries ONLY the external release gate for the Cloudpit Remote Access connector. The implementation task `gap-remote-access-server-surface` is done for AC1–AC5: the four authenticated `/api/remote-access/*` routes are mounted at `server/http-routes-wiring.ts:350`, the UI + HTTP API is the documented official start entry, and the route/lifecycle tests are green. The code landed at `697b2af87`.

What remains cannot be executed by a coding worker: a human must cut the release tag on a commit that contains the start entry **and** the released connector command, and Pitlane must run the real dev-hub E2E with a dedicated test account and write the readings back to its AC-007. This task is the single source of truth for that external gate.

The released connector command is a separate implementation task: `gap-remote-access-connector-cli` (ready). It adds `cloudpit connector --config <path> --hub <origin>`, the `DEVICE_AUTHORIZATION:` line, 0600 credential persistence, cloudflared start/stop, and the heartbeat/lifecycle wiring. The release gate must not be closed before that task lands and the tag is cut on a commit that contains it.

**Constraints (must remain true):**
- Do NOT cut the release tag on the user's behalf without explicit authorization in the active conversation.
- Do NOT use the primary/main account for the real dev-hub E2E; use a dedicated test account.
- Never write tunnelToken / instanceSecret into the repository, task body, chat, or release notes.
- The dev hub base is `https://dev.cloudpit.dev/api/connector`; production default is `https://hub.cloudpit.dev/api/connector`.
- External release tag and real E2E evidence are the only things that can close this task.

## AC

- [x] AC1 release tag: a human cuts an annotated tag on a commit that contains the Remote Access start entry (the `/api/remote-access/*` mount, `server/modules/cloud/remote-access.routes.ts`, **and** the `cloudpit connector` CLI), and records the tag name, commit SHA, and release notes. The tag must not be cut by the implementation executor or by a worker.
- [ ] AC2 real dev-hub E2E: Pitlane runs `connect → approve → 3 credentials with 0600 mode → cloudflared Registered → public HTTP 200 → revoke → Tunnel/DNS cleanup` against `https://dev.cloudpit.dev/api/connector` using a dedicated test account (not the main account). Record the exact readings (statuses, credential mode, public status code, revocation/cleanup result) with secrets redacted.
- [ ] AC3 no secret leakage: the release notes, task body, chat messages, logs, and repository contain no tunnelToken or instanceSecret; the credentials file remains 0600 and is never printed.
- [ ] AC4 write-back: the tag name/commit SHA and the dev-hub E2E readings are written back to Pitlane's `gap-p0-real-account-e2e` AC-007, and this task links to that record.

## DoD

The release tag exists and is pinned in this task; the real dev-hub E2E readings are recorded with secrets redacted; Pitlane AC-007 is updated; no main account was used and no credential bytes appear in any message or file. The implementation task remains done for AC1–AC5 and points here for the external gate.

## Current blockers (2026-12-17)

1. **CLI not landed yet.** `gap-remote-access-connector-cli` (ready) must add `cloudpit connector` and the release shim; until it lands, `connectorCmd = node /home/yale/.local/share/cloudpit/connector/connector.mjs ...` does not exist.
2. **Stale Pitlane pins.** `test/live/live-profile.json` currently pins `connectorRelease v3.2.0-m2-connector.3@d65686100` and `cloudpit v3.2.0-m2-connector.2@851a7cacb`; `d65686100` predates the remote-access routes and `851a7cacb` predates the start entry. Both must be updated to the actual release commit after the CLI lands.
3. **No `.3` tag.** Cloudpit has only `.1` (`dc55b2210`) and `.2` (`851a7cacb`). The release commit must be frozen, tagged, and pinned; a tag alone does not make the E2E pass while the harness still expects a CLI.

## Release notes draft (v3.2.0-m2-connector.3, NOT EXECUTED)

```markdown
# Cloudpit v3.2.0-m2-connector.3

Remote Access connector release.

## Highlights
- Authenticated `/api/remote-access/*` server surface: status, connect, poll, disconnect.
- `cloudpit connector` CLI: prints `DEVICE_AUTHORIZATION: {...}`, persists credentials at 0600,
  starts cloudflared with the token in the environment, and runs the heartbeat / suspended / revoked
  lifecycle.
- Settings → Remote Access UI: connect, device-code approval, online/offline status, disconnect.
- Vendored `connector-api-v1.0.0` contract (commit b4d53c9) and its SHA-256 checker.
- Suite fixes: host-env / run-private database / TMPDIR isolation, memory-aware server-phase
  concurrency ceiling.

## Compatibility
- Connector API v1 (`Connector-API-Version: 1`).
- Credentials: `<data dir>/cloud-connector/credentials.json` (0600), override
  `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- `PITLANE_BASE_URL` defaults to `https://hub.cloudpit.dev/api/connector`; dev hub:
  `https://dev.cloudpit.dev/api/connector`.

## Verification
- Canonical `bash scripts/test.sh`: tests 1129 / pass 1129 / fail 0 / cancelled 0 (recorded
  2026-12-17 on the M2-5 landing); M2-1 vendored test 13/13; remote-access routes/lifecycle 9/9.
- Release gate (`gap-remote-access-release-gate`) still requires the real dev-hub E2E with a
  dedicated test account and the tag below; those readings must be pasted back before this release
  is declared complete.

## Tag (NOT EXECUTED)

```bash
# Freeze the release commit after gap-remote-access-connector-cli lands and CI is green.
RELEASE_SHA=<full-sha-of-the-frozen-release-commit>
git tag -a v3.2.0-m2-connector.3 "$RELEASE_SHA" \
  -m "Cloudpit connector v3.2.0-m2-connector.3: /api/remote-access/* + cloudpit connector CLI"
# Do not push without explicit user authorization.
```
```

## Tag command (NOT EXECUTED)

```bash
# Human-only; run after the CLI lands and the release commit is frozen.
RELEASE_SHA=<full-sha-of-the-frozen-release-commit>
git tag -a v3.2.0-m2-connector.3 "$RELEASE_SHA" \
  -m "Cloudpit connector v3.2.0-m2-connector.3: /api/remote-access/* + cloudpit connector CLI"
# git push origin v3.2.0-m2-connector.3   # only after explicit user authorization
```

## Handoff

- Implementation: `gap-remote-access-server-surface` (done).
- CLI: `gap-remote-access-connector-cli` (ready).
- Release gate: this task (`needs-human`).
- After the CLI lands: update the two Pitlane pins, build/restart the Cloudpit server, run the
  dedicated test-account E2E, and write the readings back to Pitlane AC-007.

## Cross-repo

- Pitlane: `gap-p0-real-account-e2e` (AC-007) — needs-human; this task supplies the released connector + real E2E evidence.
- Implementation: Cloudpit `gap-remote-access-server-surface` (done, code `697b2af87`).
- CLI: Cloudpit `gap-remote-access-connector-cli` (ready).
- dev hub base: `https://dev.cloudpit.dev/api/connector`; prod default `https://hub.cloudpit.dev/api/connector`.
- Credentials: default `<data dir>/cloud-connector/credentials.json` (0600), override `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- Account-age gate (`MIN_GITHUB_ACCOUNT_AGE_DAYS`) lives on the hub; a 0-day test account only proves the flow, not the 30-day gate.

## Needs-Human

Blocked on two human-only actions: (1) cut the release tag on the commit containing the start entry and the connector CLI; (2) run the real dev-hub E2E with a dedicated test account and write the readings back to Pitlane AC-007. A worker must not cut the tag, must not use the main account, and must not print or persist any credential bytes.

该轴仍暗,理由:本任务只承载 release tag 与真实 dev-hub E2E 的人工门，无代码或架构变更。

## Release tag cut (2026-12-17, user-authorized)

- Tag: `v3.2.0-m2-connector.3` (annotated, local; not pushed)
- Commit: `18e5f387817e5e84344b90d3df7429221947b4b5`
- Tree contains: `server/modules/cloud/remote-access.routes.ts` (`/api/remote-access/*` mount at `server/http-routes-wiring.ts`), `server/modules/cli/connector.command.ts` + `connector.config.ts` + `connector.session.ts` + `connector.tunnel.ts`, `scripts/connector.mjs`, `docs/operations/remote-access-connector.md`, `docs/releases/v3.2.0-m2-connector.3.md`.
- CLI task `gap-remote-access-connector-cli`: implementation commit `0d7a44679`; worker-driver mechanical fan-in suite on candidate head `18e5f3878`: **1136 pass / 0 fail / 0 cancelled**, typecheck exit 0; task flip-done validated (merge to develop pending the repository fan-in lock at record time).
- Tag cut was explicitly authorized by the user in the active conversation (2026-12-17); no push performed.
- AC2 real dev-hub E2E and AC4 Pitlane AC-007 write-back remain pending; this task stays needs-human.


## Dev-hub E2E progress (2026-12-17)

- CLI task `gap-remote-access-connector-cli` landed and fan-in suite is green: 1136 pass / 0 fail / 0 cancelled; tag `v3.2.0-m2-connector.3` cut at `18e5f3878` (user-authorized, local).
- Pitlane live harness now reaches the released connector: hub session ready, device authorization approved, connector persisted credentials at 0600; then exited at binary resolution:
  `Pinned cloudflared 2026.12.1 binary is absent at /home/yale/.cloudpit/bin/cloudflared/2026.12.1/cloudflared`.
- The hub instance was revoked (`POST /api/instances/<id>/revoke` -> 200), Tunnel/DNS cleaned, credentials removed; no orphan.
- Remaining AC2 blocker: install the SHA-256-verified pinned cloudflared 2026.12.1 (system binary is 2026.9.3 and is correctly rejected), then re-run the dev-hub E2E. AC2/AC4 remain unchecked; this task stays needs-human.
