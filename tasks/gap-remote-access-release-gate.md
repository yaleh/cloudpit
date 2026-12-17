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

This task carries ONLY the external release gate for the Cloudpit Remote Access connector. The implementation (`gap-remote-access-server-surface`, done), the `cloudpit connector` CLI (`gap-remote-access-connector-cli`, done), and the pinned-binary installer (`gap-cloudflared-installer`, done) have landed. The remaining gate is human-only: cut the release tag and run the real dev-hub E2E with a dedicated test account, then write the readings back to Pitlane AC-007.

**Constraints:**
- Do NOT cut/push the release tag on the user's behalf without explicit authorization.
- Do NOT use the primary/main GitHub account for the real E2E; use the dedicated test account.
- Never write tunnelToken / instanceSecret into the repository, task body, chat, logs, or release notes.
- dev hub base: `https://dev.cloudpit.dev/api/connector`; production default: `https://hub.cloudpit.dev/api/connector`.
- External release tag + real E2E evidence are the only things that can close this task.

## AC

- [x] AC1 release tag: a human cut an annotated tag on a commit that contains the Remote Access start entry and the `cloudpit connector` CLI; the tag/commit/release notes are recorded.
- [ ] AC2 real dev-hub E2E: Pitlane runs `connect → approve → 3 credentials with 0600 mode → cloudflared Registered → public HTTP 200 → revoke → Tunnel/DNS cleanup` against `https://dev.cloudpit.dev/api/connector` using a dedicated test account (not the main account). Record the exact readings with secrets redacted.
- [ ] AC3 no secret leakage: release notes, task body, chat messages, logs, and repository contain no tunnelToken or instanceSecret; the credentials file remains 0600 and is never printed.
- [ ] AC4 write-back: the tag name/commit SHA and the dev-hub E2E readings are written back to Pitlane's `gap-p0-real-account-e2e` AC-007, and this task links to that record.

## DoD

The release tag exists and is pinned in this task; the real dev-hub E2E readings are recorded with secrets redacted; Pitlane AC-007 is updated; no main account was used and no credential bytes appear in any message or file. The implementation/CLI/installer tasks remain done for their scopes and point here for the external gate.

## Current state (2026-12-17)

- **Tag:** `v3.2.0-m2-connector.3` (annotated, local; **not pushed**) at `18e5f387817e5e84344b90d3df7429221947b4b5`.
- **Tree:** contains the `/api/remote-access/*` mount, the `cloudpit connector` CLI/session/tunnel files, `scripts/connector.mjs` release shim, installer, and `docs/releases/v3.2.0-m2-connector.3.md`.
- **CLI:** `gap-remote-access-connector-cli` done; fan-in `1136 pass / 0 fail / 0 cancelled`, typecheck exit 0; connector-cli 7/7.
- **Installer:** `gap-cloudflared-installer` done; `cloudpit connector install-cloudflared` is non-interactive/no-sudo, verifies SHA-256, atomic 0755, idempotent; tests 14/14.
- **Pinned binary:** `/home/yale/.cloudpit/bin/cloudflared/2026.12.1/cloudflared`, SHA-256 `0b11d07d65a43a66da5f9a883a8defe8aa5da0d69b4cfcf461601cd32cbf7657`, version `2026.12.1`, mode 0755; resolver accepts it.
- **Pitlane pins:** `live-profile.json` and `connector-release.mjs` now pin `.3@18e5f3878`; connector shim exists at `~/.local/share/cloudpit/connector/connector.mjs`.

## Dev-hub E2E run (2026-12-17T13:45Z)

- Dedicated test account `kubaohuang` (storageState + 0600 token); no main account.
- Hub session ready; device authorization approved (`U99A-PXRJ`); connector persisted credentials at mode 0600 (641 bytes, sha256 `5f63f8282d4a…`).
- Mobile probe failed with `ERR_NAME_NOT_RESOLVED` at `https://dev-kubaohuang-a93e.cloudpit.dev/`; teardown deleted the DNS record.
- Evidence writer refused to write because the document would contain a 53-char secret; the failed evidence artifact was removed.
- The process printed `LIVE FAILED` but exited 0 — a Pitlane harness defect.
- AC2/AC4 remain open. Remaining work: fix the Pitlane harness (DNS polling, secret redaction, non-zero exit), then re-run with the dedicated test account and write back.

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
- Installer: `gap-cloudflared-installer` (done).
- Release gate: this task (`needs-human`).
- After the Pitlane harness fixes: re-run the dedicated-account E2E, then write the readings back to Pitlane AC-007.

## Cross-repo

- Pitlane: `gap-p0-real-account-e2e` (AC-007) — needs-human; this task supplies the released connector + real E2E evidence.
- dev hub base: `https://dev.cloudpit.dev/api/connector`; prod default `https://hub.cloudpit.dev/api/connector`.
- Credentials: default `<data dir>/cloud-connector/credentials.json` (0600), override `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- Account-age gate (`MIN_GITHUB_ACCOUNT_AGE_DAYS`) lives on the hub; a 0-day test account only proves the flow, not the 30-day gate.

## Needs-Human

Blocked on human-only actions: (1) push the release tag only after explicit authorization; (2) run the real dev-hub E2E with the dedicated test account after the Pitlane harness fixes and write the readings back to Pitlane AC-007. A worker must not cut/push the tag, must not use the main account, and must not print or persist any credential bytes.

该轴仍暗,理由:本任务只承载 release tag 与真实 dev-hub E2E 的人工门，无代码或架构变更。
