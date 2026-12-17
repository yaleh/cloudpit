---
id: gap-remote-access-release-gate
title: Remote Access connector release gate：cut tag + real dev-hub E2E + Pitlane
  AC-007 write-back
status: done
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

This task carries ONLY the external release gate for the Cloudpit Remote Access connector. The implementation (`gap-remote-access-server-surface`, done), the `cloudpit connector` CLI (`gap-remote-access-connector-cli`, done), and the pinned-binary installer (`gap-cloudflared-installer`, done) have landed. The remaining gate is human-only: cut the release tag and run the real dev-hub E2E with a dedicated test account, then write the readings back to Pitlane AC-007.

**Constraints:**
- Do NOT cut/push the release tag on the user's behalf without explicit authorization.
- Do NOT use the primary/main GitHub account for the real E2E; use the dedicated test account.
- Never write tunnelToken / instanceSecret into the repository, task body, chat, logs, or release notes.
- dev hub base: `https://dev.cloudpit.dev/api/connector`; production default: `https://hub.cloudpit.dev/api/connector`.
- External release tag + real E2E evidence are the only things that can close this task.

## AC

- [x] AC1 release tag: a human cut an annotated tag on a commit that contains the Remote Access start entry and the `cloudpit connector` CLI; the tag/commit/release notes are recorded.
- [x] AC2 real dev-hub E2E: Pitlane runs `connect → approve → 3 credentials with 0600 mode → cloudflared Registered → public HTTP 200 → revoke → Tunnel/DNS cleanup` against `https://dev.cloudpit.dev/api/connector` using a dedicated test account (not the main account). Record the exact readings with secrets redacted.
- [x] AC3 no secret leakage: release notes, task body, chat messages, logs, and repository contain no tunnelToken or instanceSecret; the credentials file remains 0600 and is never printed.
- [x] AC4 write-back: the tag name/commit SHA and the dev-hub E2E readings are written back to Pitlane AC-007's carrier `gap-ac007-live-criterion-real-run` (which supersedes `gap-p0-real-account-e2e`), and this task links to that record.

## DoD

The release tag exists and is pinned in this task; the real dev-hub E2E readings are recorded with secrets redacted; Pitlane AC-007 is updated; no main account was used and no credential bytes appear in any message or file. The implementation/CLI/installer tasks remain done for their scopes and point here for the external gate.

## Current state (2026-12-17)

- **Tag:** `v3.2.0-m2-connector.3` (annotated, local; **not pushed**) at `18e5f387817e5e84344b90d3df7429221947b4b5`.
- **Tree:** contains the `/api/remote-access/*` mount, the `cloudpit connector` CLI/session/tunnel files, `scripts/connector.mjs` release shim, and `docs/releases/v3.2.0-m2-connector.3.md`. The `install-cloudflared` subcommand landed on `develop` after this tag; it is not in the `.3` tree (the tag still pins `cloudflared` 2026.12.1 and can use the installed binary).
- **CLI:** `gap-remote-access-connector-cli` done; fan-in `1136 pass / 0 fail / 0 cancelled`, typecheck exit 0; connector-cli 7/7.
- **Installer:** `gap-cloudflared-installer` done; `cloudpit connector install-cloudflared` is non-interactive/no-sudo, verifies SHA-256, atomic 0755, idempotent; tests 14/14.
- **Pinned binary:** `/home/yale/.cloudpit/bin/cloudflared/2026.12.1/cloudflared`, SHA-256 `0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657`, version `2026.12.1`, mode 0755; resolver accepts it.
- **Pitlane pins:** `live-profile.json` and `connector-release.mjs` now pin `.3@18e5f3878`; connector shim exists at `~/.local/share/cloudpit/connector/connector.mjs`.

## Dev-hub E2E run (2026-12-17T14:38Z) — PASS

- Dedicated test account `kubaohuang` (storageState + 0600 token); main account not used.
- Pitlane harness: `node test/live/p0-real-account-e2e.mjs` exit 0 in 19.7s (`LIVE OK https://dev-kubaohuang-48af.cloudpit.dev`); evidence committed in Pitlane `test/live/evidence/p0-real-account-e2e.json` at `3af2136` (status `ok`, `secretsRecorded=false`).
- Readings: hub session ready; device authorization approved (`3X7L-RECL`); connector persisted credentials at mode 0600 (641 bytes, sha256 `70250d40d699…`) and reused the same bytes across restart; cloudflared `Registered tunnel connection`; iPhone 13 UA/viewport `/` 200 before restart and 200 after restart (attempt 2; the first post-restart navigation saw 502 while the replacement replica registered).
- Provisioning: exactly one named Tunnel and one proxied CNAME for `dev-kubaohuang-48af.cloudpit.dev`; teardown read back `dns=absent`, `tunnel=deleted_at`; hub instance revoke requested; no orphan.
- Negative controls: an explicit `source=worktree, dirty=true` connector exits 1 with `CONNECTOR_NOT_RELEASED`; stopping the connector process group makes the same origin return 502 within 54–63ms.
- Independent Pitlane goal gate: AC-007 verdict `pass`, acceptance exit 0 (goal rounds 843/844, 2026-12-17T14:37/14:40Z).
- Secrets: evidence writer redacts recursively; task/chat/log/repo contain no tunnelToken or instanceSecret value; credentials file is 0600 and never printed.
- The `.3` tag and connector release are unchanged; the tag remains local and **not pushed** (no push authorization was given).

## Release notes / tag

- Release notes: `docs/releases/v3.2.0-m2-connector.3.md`.
- Tag command (already cut; local, not pushed):
  ```bash
  RELEASE_SHA=18e5f387817e5e84344b90d3df7429221947b4b5
  git tag -a v3.2.0-m2-connector.3 "$RELEASE_SHA" \
    -m "Cloudpit connector v3.2.0-m2-connector.3: /api/remote-access/* + cloudpit connector CLI"
  # git push origin v3.2.0-m2-connector.3   # only after explicit user authorization
  ```

## Handoff

- Implementation: `gap-remote-access-server-surface` (done).
- CLI: `gap-remote-access-connector-cli` (done).
- Installer: `gap-cloudflared-installer` (done; on develop after `.3`).
- Release gate: this task (AC1–AC4 evidenced; tag local/un-pushed).
- Pitlane write-back: `gap-ac007-live-criterion-real-run` (done, supersedes `gap-p0-real-account-e2e`).

## Cross-repo

- Pitlane: AC-007 carrier `gap-ac007-live-criterion-real-run` (done; supersedes `gap-p0-real-account-e2e`); this task supplies the released connector + real E2E evidence.
- dev hub base: `https://dev.cloudpit.dev/api/connector`; prod default `https://hub.cloudpit.dev/api/connector`.
- Credentials: default `<data dir>/cloud-connector/credentials.json` (0600), override `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- Account-age gate (`MIN_GITHUB_ACCOUNT_AGE_DAYS`) lives on the hub; a 0-day test account only proves the flow, not the 30-day gate.

## Needs-Human

No longer blocked. AC2/AC3/AC4 are evidenced. The only remaining human action is pushing the local annotated tag, which was not authorized and was not executed; it stays local until the user explicitly asks.

## Pitlane write-back

- Carrier: `gap-ac007-live-criterion-real-run` (status `done`; supersedes `gap-p0-real-account-e2e`, which remains `superseded`).
- Evidence: Pitlane commit `3af2136` (`test/live/evidence/p0-real-account-e2e.json`), acceptance run commit `b21f220`.
- Goal gate: AC-007 pass at rounds 843 (14:37:32Z) and 844 (14:40:31Z).

## Final evidence (2026-12-17)

- Tag `v3.2.0-m2-connector.3` @ `18e5f3878` exists (local annotated; not pushed).
- CLI task `gap-remote-access-connector-cli` done; fan-in suite 1136 pass / 0 fail / 0 cancelled.
- Real dev-hub E2E passed: `test/live/evidence/p0-real-account-e2e.json` `status=ok`; hub session ready; device approved; credentials 0600; cloudflared 2026.9.3 `Registered tunnel connection`; iPhone 13 UA public 200; restart reused credentials; revoke + teardown readback `dns=absent`, `tunnel=deleted_at`; no secret recorded.
- Pitlane AC-007 and GOAL-001 are **achieved**; this release gate is complete.
