# Operating a Shared Instance

This is the operator runbook for Shared Instance mode. Per ADR-008, a **shared multi-user
workspace is the default** and `SHARED_INSTANCE=0` is a one-release single-user escape hatch; the
running code still treats an unset value as single-user until the GOAL-070 default-flip task lands.
The security model, role matrix and audit ledger are described in
[the Shared Instance security page](../security/shared-instance.md).

> The task that introduced this runbook did not restart the running production server. Every step
> below is a deployment-time action for whoever operates the instance.

## Before you start

- Put the service behind a reverse proxy with TLS before exposing it. The browser cookie is
  `Secure` only when the server runs with `NODE_ENV=production`; plain HTTP is for local testing.
- Back up `auth.db` (path given to the server as `DATABASE_PATH`) **together with its `-wal` and
  `-shm` siblings**. Shared Instance adds columns to `users` and creates
  `shared_instance_approval_ledger`; both are additive and idempotent, but a main-file-only copy can
  miss writes still in the WAL.
- Set an explicit `SHARED_INSTANCE_SESSION_SECRET`. Multi-user cookies and browser-session tickets
  are signed with it; the flip removes the legacy `JWT_SECRET` fallback, and an unset secret is a
  startup error.
- Decide who will be the first Owner. That account is created out of band (next section); there is
  deliberately no public "first user becomes Owner" route. Multi-user startup fails closed unless
  the database is readable and at least one active Owner exists.

## Boot in multi-user mode

1. Stop the server.
2. Provision the first Owner (and any initial Writer/Reader accounts) against the same database:

   ```bash
   node scripts/shared-instance/provision-accounts.mjs \
     --database /path/to/auth.db \
     --password '<initial password>' \
     --account owner:alice
   ```

   The command is idempotent per username and prints one `__PROVISION__<json>` summary line with
   the account ids. It never prints the password.

3. Start the server with the explicit session secret and database:

   ```bash
   SHARED_INSTANCE_SESSION_SECRET='<random secret>' \
   DATABASE_PATH=/path/to/auth.db npm run server
   ```

   Under the ADR-008 default, an unset `SHARED_INSTANCE` means multi-user; `1`/`true` is the same
   mode. `0`/`false` selects the single-user escape hatch. (Until the flip task lands, the running
   code still needs `SHARED_INSTANCE=1` to mount the shared router.)

   **Startup preflight.** Right after the idempotent migration and before the server binds its
   port, multi-user boot proves the `users` table is readable and holds at least one
   `role='owner' AND status='active'` account. Otherwise the process exits 1 without listening and
   prints the exact remedy — the provisioning command from step 2:

   ```
   [ERROR] Shared-instance startup preflight failed: the database has no active Owner account (0 found).
   A multi-user instance cannot start without an active Owner: there is no public bootstrap route,
   and this process will not bind its port. Provision the account out of band, then start again:
     node scripts/shared-instance/provision-accounts.mjs --database /path/to/auth.db --password '<initial-password>' --account owner:<username>
   A single-user install that does not want multi-user mode can start with SHARED_INSTANCE=0.
   ```

   The preflight is a boot-path check, not a route: it is deliberately not part of the shared
   services factory, so the shipped shared-instance tests can still mount the REST surface before
   seeding accounts with a synthetic bootstrap principal. An upgraded single-user database already
   passes — the migration promotes its existing row to `role='owner'`, `status='active'`, and the
   account logs in through the shared login with its old password. `SHARED_INSTANCE=0` skips the
   preflight entirely.

4. Verify the mount. A `GET` is not a reliable discriminator: the SPA static layer answers unmatched
   GETs with `index.html`, so use a POST that only the shared router handles, or the shared
   session route:

   ```bash
   # 401 = shared router mounted; bare 404 = not mounted.
   curl -s -o /dev/null -w '%{http_code}\n' -X POST \
     -H 'content-type: application/json' -d '{}' \
     http://127.0.0.1:3001/api/shared-instance/login
   ```

   Then open the UI, sign in with the Owner, and confirm the account-management surface is present.

## Roll out the default flip

Use this checklist when GOAL-070's default-flip task lands and multi-user becomes the default.
Nothing here is reversible without the backup in step 1.

1. **Back up the database, including the WAL.** Stop the server (or use SQLite's online backup) and
   copy `auth.db`, `auth.db-wal` and `auth.db-shm` together. A main-file-only copy can lose the
   latest writes.
2. **Build and pin the artifacts.** Run `npm run build` and confirm `dist-server/build-info.json`
   and `dist/build-info.json` name the source commit you intend to run. Do not roll out a build that
   is older than the source you reviewed.
3. **Restart in a maintenance window.** `cloudpit-server` and every child session share one process
   group (one PGID), so restarting the server **terminates those child sessions**. Announce the
   window, drain or accept the lost turns, then stop and start the service.
4. **Verify each role and each surface, not just the login:**
   - Owner, Writer and Reader each sign in and get their own role's UI.
   - WebSocket: each role's session connects (the upgrade and the first frame are both authorized).
   - MCP: a token minted for each role resolves to that account and role.
   - OAuth consent: a role can read/decide its own consent and revoke its own grants; client
     administration is Owner-only.
   - Settings: personal tabs work for every role, provider tabs for Writer/Owner, instance tabs for
     Owner; a hidden tab must not still send requests.
   - Reader write attempts are refused **server-side**, not merely hidden.
5. **Rehearse rollback before you need it.** Start the same database with `SHARED_INSTANCE=0` in an
   isolated instance and confirm the shared router is unmounted and the legacy single-user auth path
   is active. Record the readings; the rehearsal for this task is in
   `docs/evidence/shared-instance-default-migration/rollback-exercise.json`:
   - shared boot (`SHARED_INSTANCE=1`): `GET /api/shared-instance/session` = 401 and
     `POST /api/shared-instance/login` = 401;
   - rollback boot (`SHARED_INSTANCE=0`): `POST /api/shared-instance/login` = 404 (not mounted),
     `GET /api/auth/status` = 200, `GET /health` = 200 in both boots.
6. **Keep the escape hatch for at least one release.** Do not delete the `SHARED_INSTANCE=0` path,
   the legacy JWT escape routes or the additive columns in the same change.

## Day-2 account operations

All of these are Owner-only and go through the shared-instance gate; a Writer or Reader receives
`403`. In the UI these are the account-management actions. Over HTTP they are:

```bash
# List accounts (Owner cookie + x-csrf-token from the login answer).
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" http://127.0.0.1:3001/api/shared-instance/accounts

# Create a Reader.
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"username":"carol","password":"<password>","role":"reader"}' \
  http://127.0.0.1:3001/api/shared-instance/accounts

# Change a role, disable an account, or revoke a minted token.
curl -s -X PATCH -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"role":"writer"}' http://127.0.0.1:3001/api/shared-instance/accounts/<id>/role
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"status":"disabled"}' http://127.0.0.1:3001/api/shared-instance/accounts/<id>/status
curl -s -X DELETE -b cookies.txt -H "x-csrf-token: $CSRF" \
  http://127.0.0.1:3001/api/shared-instance/tokens/<tokenId>
```

A role change, a disable or a token revocation is effective on the account's **next** request or
frame, including closing its live WebSocket with code `4001`. No restart is needed.

CLI/MCP clients authenticate with `Authorization: Bearer <token>`; the token is bound to the
account and re-reads the live role/status on every use.

## GitHub OAuth (Owner, Web-configured)

GitHub sign-in and account linking are configured from the browser — no restart and no
environment edit is needed. Sign in as the Owner, open **Settings → Account**, and fill in
**GitHub OAuth**:

- **Client ID** and **Client secret** from the GitHub OAuth App. The secret is write-only: the
  reading returns only a mask, and leaving the field blank on a later save keeps the stored value.
- **Public origin**: the exact origin users open Cloudpit from (for example
  `https://cloudpit.example.com`). It must be a bare origin, with no path.
- **Authorization callback URL**: derived from the public origin and shown read-only/copyable;
  paste it into the GitHub OAuth App as the callback. It is
  `<public origin>/api/shared-instance/github/callback`.

Saving is version-checked (`409 VERSION_CONFLICT` means reload and save again) and
Owner-authorized (`403 SHARED_INSTANCE_FORBIDDEN` for Reader/Writer). A successful save is
effective on the **next** authorization in the running process — `startLogin` / `startBind`
re-read the configuration every time.

Precedence is **settings document → complete environment triple → none**, never a mix of the
two. The environment fallback is for a headless first boot and is documented in `.env.example`:

```bash
SHARED_INSTANCE_GITHUB_CLIENT_ID=...
SHARED_INSTANCE_GITHUB_CLIENT_SECRET=...
SHARED_INSTANCE_PUBLIC_ORIGIN=https://cloudpit.example.com
```

The document is `~/.config/cloudpit/github-oauth.json` (`0600`) and the secret file is
`~/.config/cloudpit/github.secrets/client-secret.key` (`0600`; a wider mode is reported as a
warning, and a widened file can be fixed without a restart). A malformed document is reported
with `corrupt: true` plus its version, so one Web save with that version repairs it. GitHub
Enterprise upstream URLs are environment-only (`SHARED_INSTANCE_GITHUB_AUTHORIZE_URL`,
`_TOKEN_URL`, `_API_BASE_URL`) so an Owner cannot send the client secret to an arbitrary host.

### First authorization and `session_required`

The browser session cookie stays `SameSite=Strict`. GitHub's first authorization shows its own
consent page, so the return navigation is cross-site and a Strict session is not sent. Bind start
therefore also sets a **Lax, HttpOnly proof cookie** scoped to the callback path and valid for at
most ten minutes; the callback accepts it only when it proves the same account and state, and
then clears it. The proof cookie is never sent to GitHub. If you still see `session_required`, the
proof cookie was dropped (a privacy extension stripping `Set-Cookie`, or more than ten minutes
spent on the consent page): start the link again.

| Symptom | Meaning / action |
| --- | --- |
| Login start redirects to `/?github=error&reason=not_configured` | No complete settings document and no complete env triple. Save the OAuth App in Settings → Account (or set all three env values). |
| `503 SHARED_INSTANCE_GITHUB_NOT_CONFIGURED` on bind start | Same as above: the flow is not configured in the running process. |
| Bind callback returns `session_required` | The Strict session and the Lax proof were both absent; restart the link (see above). |
| `session_mismatch` / `conflict` | The proof or session belongs to another account, or the GitHub subject is already bound elsewhere. Nothing is written. |
| `409 VERSION_CONFLICT` on save | Another tab saved the document. Reload the page and save again. |
| `403 SHARED_INSTANCE_CSRF_INVALID` | The save was sent without `x-csrf-token` from the login answer. |
| `403 SHARED_INSTANCE_FORBIDDEN` | The caller is not the Owner (or lacks `settings.manage`). |

## Change a password / local recovery

Web UI changes need a running server. `cloudpit passwd` writes directly through the same
credential use cases the API uses — same scrypt hash, same policy, same atomic `session_version`
bump — against the database file, so it also works while the server is stopped.

### Through the Web UI / HTTP

Settings → **Account** is the self-service surface for both install modes. In shared mode it calls:

```bash
# Self-service: prove the current password; the answer re-signs this browser.
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"currentPassword":"<old>","newPassword":"<new>"}' \
  http://127.0.0.1:3001/api/shared-instance/password

# Owner reset of another account (Users & Roles): no current password of the target.
curl -s -b cookies.txt -H "x-csrf-token: $CSRF" -H 'content-type: application/json' \
  -d '{"newPassword":"<new>"}' \
  http://127.0.0.1:3001/api/shared-instance/accounts/<id>/password
```

A wrong current password is `400` and does not end the session. A shared self-change answers a new
cookie + CSRF token; every other session of that account is refused on its next request/frame, and
an Owner reset closes the target's live sockets in this process (`4001`). The single-user mode
exposes `POST /api/auth/password` instead; that route does not exist while `SHARED_INSTANCE` is on.
CLI/MCP bearer tokens are not revoked by a password change.

### With the server stopped

```bash
# Self-service: prompts on the terminal; input is not echoed.
cloudpit passwd                 # the only active account
cloudpit passwd alice

# Owner-style reset from this machine (no current password): the recovery path.
cloudpit passwd --user alice --reset

# Non-interactive automation: the value comes from stdin, never from argv.
printf '%s\n' "$NEW_PASSWORD" | cloudpit passwd --user alice --reset --password-stdin

# Point at an explicit database (the same file the server gets as DATABASE_PATH).
cloudpit passwd --user alice --reset --database-path /path/to/auth.db
```

Rules:

- Passwords are never accepted on argv (`--password` exits `2`): the process list and shell
  history would expose them. Interactive input is read with terminal echo off.
- `--password-stdin` is valid only with `--reset`. A self-service change needs both the current
  and the new password, and stdin cannot say which is which.
- `--reset` authorizes through the account service's Owner gate with a local service principal;
  a machine that can write `auth.db` is already trusted. It is not bare SQL.
- A Reader may change their OWN password (proving the current one) but cannot reset anyone else.

Effect and limits:

- The write is atomic: the new hash and the `session_version` bump land in one statement. Every
  outstanding cookie session is refused on its **next request or WebSocket frame**.
- `cloudpit passwd` is a separate process, so it cannot close sockets the server already holds.
  Expect "next request/frame", not "all connections dropped immediately".
- CLI/MCP bearer tokens do **not** lose validity automatically on a password change (they are
  explicit credentials). Revoke one with `DELETE /api/shared-instance/tokens/<tokenId>`.
- Back up `auth.db` (plus its `-wal`/`-shm` siblings) before a batch of resets; a reset is
  irreversible.

Exit codes: `0` success, `1` authentication/runtime failure (wrong current password, unknown
account, refused role), `2` usage or security refusal.

## Reading the audit ledger

Approval decisions are recorded append-only in `shared_instance_approval_ledger`. To inspect them
without a running application:

```bash
sqlite3 /path/to/auth.db \
  "SELECT at, actor_user_id, actor_role, surface, operation, target, result, idempotency_key
   FROM shared_instance_approval_ledger ORDER BY id DESC LIMIT 20;"
```

The same rows are available to code through `approvalLedger.query(filter)` /
`approvalLedger.exportLedger(filter)` (`server/modules/auth/shared-instance/approval-ledger.ts`).
The table has no UPDATE/DELETE path: the triggers installed by the migration abort both.

## Verify an install

```bash
# The acceptance criterion AC-540 runs: typecheck, the full suite, then the real
# three-browser Shared Instance criterion. Fails fast if an input is missing.
node scripts/shared-instance/final-acceptance.mjs

# Or the browser criterion alone, against an isolated spawned server.
npx playwright test e2e/shared-instance-multi-browser.spec.ts

# The independent entry audit (negative controls included).
node scripts/shared-instance/security-audit.mjs --check --write-doc docs/security/shared-instance-audit.md
```

## Troubleshooting

| Symptom | Meaning / action |
| --- | --- |
| `404` on `/api/shared-instance/...` | The server is in single-user mode: `SHARED_INSTANCE` was absent/false at boot. Restart with the explicit value. |
| `401 SHARED_INSTANCE_UNAUTHENTICATED` | No/expired session cookie or revoked token. Sign in again. A disabled account keeps answering `401` until re-enabled. |
| `403 SHARED_INSTANCE_CSRF_INVALID` | The cookie request is missing (or mistyping) `x-csrf-token` from the login answer. A bearer token needs none. |
| `403 SHARED_INSTANCE_FORBIDDEN` | The role lacks the capability (e.g. Reader writing, Writer managing accounts). This is server-side authorization, not a hidden control. |
| `403 SHARED_INSTANCE_ROUTE_UNCLASSIFIED` | The route is not in the REST inventory, so it is default-denied for every role (including Owner). Classifying it is a code change in `server/modules/auth/shared-instance/rest-inventory.ts`, not a UI setting. |
| A minted token stops working | It was revoked, expired, or its account was disabled/demoted. Check `access_tokens.revoked_at` and `users.status`/`role`. |

## Roll back to single-user

After the default flips, rollback means selecting the escape hatch **explicitly**; an unset
`SHARED_INSTANCE` is multi-user and is no longer a single-user rollback.

1. Stop the server.
2. Start it with `SHARED_INSTANCE=0` (or `false`).
3. The shared-instance router and REST gate are not mounted; the existing JWT single-user flow is
   active again. The added columns and the audit table remain in the database and are simply not
   read by the single-user path.
4. Check the escape hatch with the same POST probe: `POST /api/shared-instance/login` answers a bare
   `404` while `GET /api/auth/status` answers `200`. An unmatched `GET` is served by the SPA layer,
   so it does not tell you whether the router is mounted.

Do not delete the audit table or the added columns to "roll back": they are additive and leaving
them in place is harmless. The escape hatch is kept for at least one release; schedule its removal
as an explicit later decision, not as part of an incident rollback.
