# Cloudpit v4.0.0 — release notes

v4.0.0 is a major release on top of [v3.3.2](./cloudpit-v3.3.2-release-notes.md). It makes the
**shared multi-user workspace the default**: an unset `SHARED_INSTANCE` now boots multi-user,
which requires an explicit `SHARED_INSTANCE_SESSION_SECRET` and an active Owner. Single-user is
the explicit, one-release escape hatch `SHARED_INSTANCE=0`. This release carries **no database
schema change**.

## Breaking change: multi-user is the default

- `SHARED_INSTANCE` unset, empty or unknown ⇒ **multi-user**; `1`/`true` ⇒ multi-user;
  `0`/`false` ⇒ single-user escape hatch, kept for at least one release.
- Multi-user boot **fails closed** when `SHARED_INSTANCE_SESSION_SECRET` is absent (there is no
  legacy `JWT_SECRET` fallback) and when the database has no active Owner. Provision the first
  Owner out of band with `scripts/shared-instance/provision-accounts.mjs`.
- Legacy `/api/auth` register/login/refresh routes are mounted **only** for the single-user
  escape hatch; in multi-user they answer 404. The two supported authentication surfaces are the
  shared-instance cookie login and CLI/MCP bearer tokens.
- An existing single-user database upgrades in place: its account becomes an active Owner and
  can log in through the shared login with its old password.

### Before you upgrade

1. Back up `auth.db` together with its `-wal` and `-shm` siblings.
2. Either set `SHARED_INSTANCE_SESSION_SECRET` to a fresh random value (64 hex characters) and
   confirm there is an active Owner, or set `SHARED_INSTANCE=0` to keep single-user for one
   release.
3. Restart and verify `/health`, then the three roles (Owner/Writer/Reader) or the single-user
   escape hatch.
4. No schema migration ships in 4.0.0; rolling the code back is safe, but the environment still
   decides the boot mode.

The production rollout and rollback rehearsal remains an operator gate tracked by
`gap-shared-instance-default-flip-rollout`; cutting this release is not that rollout.

## Highlights

### Shared instance

- Opt-in becomes default: multi-user boot with Owner/Writer/Reader, one default-deny REST gate
  and the shared cookie/WS gate.
- A fail-closed startup preflight proves a readable database and at least one active Owner
  before the server listens.
- Legacy JWT auth is escape-hatch-only; the single-user Settings dialog hides Users & Roles
  (16 tabs), while a shared Owner keeps all 17.
- Writer attachment uploads are accepted and refusals are named.

### Release engineering

- A mechanical release preflight checks branch/HEAD/remote identity, version pins, release-notes
  presence, migration statements, tag collision and the docs gates.
- A release rehearsal runs release-it in a throwaway repository and asserts the `/health` sync
  and the pre-publish docs gate.
- Screenshots are captured from a SHA-pinned detached worktree, written atomically, and demo
  state paths are redacted before the forbidden scan.
- The isolated acceptance instance accepts `--settings-extra` before boot and stops a restarted
  unit; a local-instance update script performs pull/build/restart and polls `/health`.
- `cloudpit --version` short-circuits before env and database initialization; the in-app npm
  update allows native addon install scripts on npm 11.

### Observation and experiments

- Engineering-case queries are normalized for CJK retrieval.
- Voice target-speaker-extraction experiments (WeSep, USEF, REAL-TSE) and offline separation
  evaluations are recorded; they are experiment-surface work, not new runtime providers.

## Fixes

- Screenshot capture pipeline repairs (atomic staging, ready-page waits, path redaction) and a
  recapture of the sixteen documentation screenshots.
- Single-user and shared-instance test/e2e boots pin `SHARED_INSTANCE` explicitly; suite lint
  and tree gates were repaired.
- Voice-validation WIP boundary reporting and task Touches resolution.

## Distribution

- npm: `@yalehwang/cloudpit@4.0.0`, dist-tag `latest`.
- GitHub Release `v4.0.0` / **Cloudpit v4.0.0**, with the Windows installer
  (`cloudpit-desktop-4.0.0-win-x64.exe`), its checksum (`SHASUMS256-windows.txt`) and the
  local-server runtime (`cloudpit-local-server-v4.0.0-win-x64.tar.gz` + `.sha256`).
- Verification: `GITHUB_TOKEN="$(gh auth token)" node
  scripts/cloudpit-distribution-check.mjs --release --version 4.0.0 --json` must exit 0 with
  `violations: []`; the checker's default version is now 4.0.0.
- Verification evidence: the post-release reading is retained at
  `docs/evidence/cloudpit-v4.0.0-distribution-check.txt` (command, capture time, exit code and
  the exact `--json` output); the file is committed after the release run.
