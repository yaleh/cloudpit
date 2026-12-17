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
---
## Proposal

This task carries ONLY the external release gate for the Cloudpit Remote Access connector. The implementation task `gap-remote-access-server-surface` is done for AC1–AC5: the four authenticated `/api/remote-access/*` routes are mounted at `server/http-routes-wiring.ts:350`, the UI + HTTP API is the documented official start entry, and the route/lifecycle tests are green. The code landed at `697b2af87`.

What remains cannot be executed by a coding worker: a human must cut the release tag on a commit that contains the start entry, and Pitlane must run the real dev-hub E2E with a dedicated test account and write the readings back to its AC-007. This task is the single source of truth for that external gate.

**Constraints (must remain true):**
- Do NOT cut the release tag on the user's behalf without explicit authorization in the active conversation.
- Do NOT use the primary/main account for the real dev-hub E2E; use a dedicated test account.
- Never write tunnelToken / instanceSecret into the repository, task body, chat, or release notes.
- The dev hub base is `https://dev.cloudpit.dev/api/connector`; production default is `https://hub.cloudpit.dev/api/connector`.
- External release tag and real E2E evidence are the only things that can close this task.

## AC

- [ ] AC1 release tag: a human cuts an annotated tag on a commit that contains the Remote Access start entry (the `/api/remote-access/*` mount and `server/modules/cloud/remote-access.routes.ts`), and records the tag name, commit SHA, and release notes. The tag must not be cut by the implementation executor or by a worker.
- [ ] AC2 real dev-hub E2E: Pitlane runs `connect → approve → 3 credentials with 0600 mode → cloudflared Registered → public HTTP 200 → revoke → Tunnel/DNS cleanup` against `https://dev.cloudpit.dev/api/connector` using a dedicated test account (not the main account). Record the exact readings (statuses, credential mode, public status code, revocation/cleanup result) with secrets redacted.
- [ ] AC3 no secret leakage: the release notes, task body, chat messages, logs, and repository contain no tunnelToken or instanceSecret; the credentials file remains 0600 and is never printed.
- [ ] AC4 write-back: the tag name/commit SHA and the dev-hub E2E readings are written back to Pitlane's `gap-p0-real-account-e2e` AC-007, and this task links to that record.

## DoD

The release tag exists and is pinned in this task; the real dev-hub E2E readings are recorded with secrets redacted; Pitlane AC-007 is updated; no main account was used and no credential bytes appear in any message or file. The implementation task remains done for AC1–AC5 and points here for the external gate.

## Touches

- tasks/gap-remote-access-release-gate.md

## Cross-repo

- Pitlane: `gap-p0-real-account-e2e` (AC-007) — needs-human; this task supplies the released connector + real E2E evidence.
- Implementation: Cloudpit `gap-remote-access-server-surface` (done, code `697b2af87`).
- dev hub base: `https://dev.cloudpit.dev/api/connector`; prod default `https://hub.cloudpit.dev/api/connector`.
- Credentials: default `<data dir>/cloud-connector/credentials.json` (0600), override `CLOUD_CONNECTOR_CREDENTIALS_PATH`.
- Account-age gate (`MIN_GITHUB_ACCOUNT_AGE_DAYS`) lives on the hub; a 0-day test account only proves the flow, not the 30-day gate.

## Needs-Human

Blocked on two human-only actions: (1) cut the release tag on the commit containing the start entry; (2) run the real dev-hub E2E with a dedicated test account and write the readings back to Pitlane AC-007. A worker must not cut the tag, must not use the main account, and must not print or persist any credential bytes.

该轴仍暗,理由:本任务只承载 release tag 与真实 dev-hub E2E 的人工门，无代码或架构变更。
