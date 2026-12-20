# Shared Instance: opt-in multi-user mode

Cloudpit ships as a **single-user** install: the first registration creates one account and every
request is scoped to it. Shared Instance is an **opt-in** mode on the same SQLite file that adds
three local roles — Reader, Writer and Owner — behind one server-side authorization gate. Nothing
in this page is enabled by default, and no project ACL, workspace, tenant partition or Pitlane is
part of the mode.

- Enablement and operating steps: [Shared Instance operations](../operations/shared-instance.md)
- The independent entry audit and its negative controls:
  [shared-instance-audit.md](shared-instance-audit.md),
  [shared-instance-entry-audit.md](shared-instance-entry-audit.md)
- The executable machine record: `docs/security/shared-instance-entry-inventory.json`

## Enablement

| `SHARED_INSTANCE` | Mode |
| --- | --- |
| unset, empty, `0`, `false`, anything else | single-user (the shipped default) |
| `1` or `true` (trimmed, case-insensitive) | shared instance |

The switch is read by `isSharedInstanceEnabled()` in
`server/modules/auth/shared-instance/mode.ts` on every call, so it must be set on the **server
process**. It is not a UI toggle and it cannot be turned on per request.

When the mode is off, `mountSharedInstanceRestGate` mounts nothing
(`server/modules/auth/shared-instance-rest-wiring.ts`) and the existing JWT middleware, login flow,
writes and absence of CSRF are byte-for-byte what they were.

## First Owner and account provisioning

A fresh database has no shared-instance account, and there is **no public "first account is
Owner" route** — on an exposed host that would let anyone claim the role. Provision out of band
with the shipped account service:

```bash
node scripts/shared-instance/provision-accounts.mjs \
  --database /path/to/auth.db \
  --password '<owner password>' \
  --account owner:alice \
  --account writer:bob \
  --account reader:carol
```

- `--database` is the same value the server receives as `DATABASE_PATH`.
- `--account <role>:<username>` is repeatable; roles are `owner`, `writer`, `reader`.
- The command is idempotent per username: an existing account is reported `exists` and left
  untouched. It never prints the password; the stored form is a salted scrypt hash.
- It prints one `__PROVISION__<json>` line with the created/existing account ids.

After the first Owner exists, the Owner manages the other accounts through the UI or the HTTP API
(`POST /api/shared-instance/accounts`, `PATCH /api/shared-instance/accounts/:userId/role`,
`POST /api/shared-instance/accounts/:userId/status`). Every one of those writes is authorized by
the same gate.

## Roles and capabilities

The vocabulary and role matrix live in one file,
`server/modules/auth/shared-instance/contract.ts`; the executable decision is
`server/modules/auth/shared-instance/gate.ts`. Adapters never re-derive a role judgment.

| Role | May do |
| --- | --- |
| `reader` | browse projects, sessions, historical transcripts, the read-only live output and necessary metadata, exactly the `READER_WHITELIST` operations |
| `writer` | everything a Reader may do, plus the project/session/message/file/terminal/port-forward/approval operations the single-user app already allows |
| `owner` | everything a Writer may do, plus account creation, role changes, disable and token revocation (`account.manage`) |

Two rules make the matrix fail closed:

- **Unclassified operations are denied for every role.** `resolveOperation()` answers `null` for
  an operation absent from `OPERATION_CATALOG`, and the gate refuses it. A new REST mount, WS frame
  or MCP tool stays refused until it is named in the inventory and classified.
- **A surface cannot relabel itself.** When an adapter supplies an operation class, capability or
  surface that disagrees with the catalog, the request is denied rather than accepted under the
  adapter's declaration.

Entry surfaces covered by the one gate: REST (`rest-gate.ts` + `rest-inventory.ts`), WebSocket
frames (`ws-gate.ts`), MCP tools (`mcp-gate.ts`), proxy/file/terminal/port-forward handlers and
implicit agent launches (`entry-gate.ts`), plus the account/token routes
(`auth.routes.ts`). The WebSocket gate is wired into the production composition
(`server/websocket-wiring.ts`) both at the upgrade and per inbound frame.

## OAuth consent and connected apps

The MCP OAuth consent screen and the settings "connected apps" surface are classified per
shape, not per mount. The consent context/decision and the caller's **own** grants/tokens are
authenticated self-service (capability `mcp.authorize`): a Reader may drive its own consent and
revoke its own grants, but never another account's. OAuth **client administration** stays
Owner-only (capability `account.manage`). Unlisted methods and paths remain default-denied.

| Shape | Operation | Capability |
| --- | --- | --- |
| `GET /api/oauth/authorize/context` | `mcp.consent.read` | `mcp.authorize` |
| `POST /api/oauth/authorize/decision` | `mcp.consent.decide` | `mcp.authorize` |
| `GET /api/settings/oauth-tokens` | `mcp.grants.read` | `mcp.authorize` |
| `GET /api/settings/oauth-grants` | `mcp.grants.read` | `mcp.authorize` |
| `DELETE /api/settings/oauth-grants/:grantId` | `mcp.grants.revoke` | `mcp.authorize` |
| `GET /api/settings/oauth-clients` | `settings.manage` | `account.manage` (Owner) |
| `PATCH /api/settings/oauth-clients/:clientId/disable` | `settings.manage` | `account.manage` (Owner) |
| `POST /api/oauth/clients` | `settings.manage` | `account.manage` (Owner) |

The rows live in `rest-inventory-oauth.ts`, composed by `rest-inventory.groups.ts` and spread
into `rest-inventory.ts`, so the main inventory stays under its line budget and the independent
audit reads the same composed table. The consent flow itself is unchanged from single-user: a
read-only grant needs only the session; a state-changing scope re-confirms the signed-in user's
own password, and the decision binds the grant to the authenticated user id.

## Browser sessions, CSRF and tokens

**Session cookie.** A successful `POST /api/shared-instance/login` sets `cp_shared_session`:
`HttpOnly`, `SameSite=Strict`, `Path=/`, seven-day `Max-Age`, and `Secure` when
`NODE_ENV === 'production'`. The cookie carries the user id, the account's current
`session_version` and a CSRF secret, signed with HMAC-SHA256.

**CSRF.** Every unsafe request authenticated by the cookie must carry the `x-csrf-token` header
whose value the server returned at login. A missing or wrong token is `403`
`SHARED_INSTANCE_CSRF_INVALID`, refused before the handler. A bearer token is an explicit header,
not ambient browser state, so it needs no CSRF token.

**CLI/MCP tokens.** An Owner mints a token with
`POST /api/shared-instance/tokens` (`{ "userId": <id>, "kind": "cli" | "mcp" }`); the raw secret is
returned once and only its SHA-256 hash is stored in `access_tokens`. Clients send
`Authorization: Bearer <token>`. The token resolves to the same `Principal` as a cookie, bound to
that account.

## Revocation is next-request

Disabling an account, changing its role, changing its status or revoking a token takes effect on
the **next request or frame**, with no server restart and no cache:

- REST: a resolved session re-reads the live account; a disabled or deleted account answers `401`
  `SHARED_INSTANCE_UNAUTHENTICATED`; a demoted account keeps only its new role's operations.
- Tokens: a revoked/expired token or a disabled account resolves to `null` and the request is
  `401`.
- Live WebSockets: a disable, role change or token revocation closes the account's open sockets
  with close code `4001` (reason `revoked`); a frame from an identity that has disappeared is
  refused as well.

## Password change and recovery

A password can be replaced without stopping the server, and recovered without a successful login
when the server is stopped. Both paths use the same credential write: the composite verifier, the
same scrypt hash for every new write, and one SQL statement that updates `password_hash` and bumps
`session_version` together.

| Path | Route / command | Who | Requires |
| --- | --- | --- | --- |
| Self-service (shared) | `POST /api/shared-instance/password` | any signed-in role, Reader included | the current password |
| Owner reset (shared) | `POST /api/shared-instance/accounts/:userId/password` | Owner | Owner capability; no current password of the target |
| Self-service (single-user) | `POST /api/auth/password` | the one local account | the current password; this route is **not mounted** in shared mode |
| Local recovery | `cloudpit passwd` / `cloudpit passwd --user <name> --reset` | whoever can read/write `auth.db` | TTY input or `--password-stdin`; `--reset` uses a local service principal through the Owner gate |

Semantics:

- **Current password required for self-service.** A wrong current password is `400`
  `SHARED_INSTANCE_PASSWORD_CURRENT_INVALID` (single-user answers its own `400`); it is not `401`.
  `401` is reserved for "no or invalid session", so a mistyped current password never logs the
  browser out. Policy refusals (empty, shorter than six characters, unchanged) are `400` with a
  stable code as well.
- **The current browser is re-signed.** A successful shared self-change returns a new
  `cp_shared_session` cookie and CSRF token, so the browser that made the change stays signed in.
  Every other session of that account (including another browser context and the CLI's cookie
  sessions) is refused on its **next** request or WebSocket frame because its `session_version`
  no longer matches.
- **Owner resets force the target to sign in again.** `resetByOwner` writes the same atomic row and
  fans out a `password-changed` revocation; in the server process that closes the target's live
  WebSockets with close code `4001`. A Reader may change their **own** password but cannot reset
  anyone else; an Owner cannot reset themselves through this route (`400`) and must prove the
  current password instead.
- **Tokens are not auto-revoked.** CLI/MCP bearer tokens are explicit credentials and do not read
  `session_version`, so a password change neither extends nor revokes them. Revoke a token with
  `DELETE /api/shared-instance/tokens/:tokenId`.
- **The CLI is a separate process.** `cloudpit passwd` writes the same database row and is the
  recovery path while the service is stopped, but it cannot close sockets the server already
  holds. Its effect is "next request or frame", not "all connections dropped immediately"; the
  next frame of a cookie session is refused. See the
  [operations runbook](../operations/shared-instance.md#change-a-password--local-recovery).
- **bcrypt/scrypt migration.** The one composite verifier accepts legacy bcrypt
  (`$2a$`/`$2b$`/`$2y$`) and the `scrypt$...` form written by provisioning, account creation and
  every change. Verification is read-only and never rehashes automatically, so switching a live
  bcrypt database to `SHARED_INSTANCE=1` no longer locks the original Owner out; the old hash keeps
  working until that password is explicitly changed.
- **Rollback and backup.** Back up `auth.db` and its `-wal`/`-shm` siblings before a reset: a reset
  is irreversible and the plaintext cannot be recovered from the hash. Rolling back to single-user
  (`SHARED_INSTANCE` unset) leaves the added columns and the audit table in place; the single-user
  path ignores them.

## Isolated headless MCP browser handoff

A headless MCP browser in an isolated profile does not inherit the user's live browser session, and
a legacy JWT is not a shared-instance credential. The handoff lets a user authorize such a browser
as their **own current account and role** without copying a long-lived cookie/JWT into the MCP
profile, adding a persistent test account, or elevating a Reader/Writer to Owner.

- `POST /api/shared-instance/browser-session/grant` (session cookie + CSRF) returns a one-time
  ticket. The account and role are derived server-side from the resolved principal; the request
  body cannot name another user or select a role.
- The ticket is random, returned once, stored only as a SHA-256 hash, single-use, expiring in at
  most **15 minutes**, and revocable through
  `DELETE /api/shared-instance/browser-session/grants/:grantId` (the caller's own unused grants
  only). Nothing logs the ticket.
- `POST /api/shared-instance/browser-session/exchange` carries the ticket in the
  `x-browser-session-ticket` header (never a URL query), re-reads the live account
  status/role/`session_version`, refuses an account disabled or changed since issue, consumes the
  row exactly once (a replay or two racing exchanges yield one cookie at most), and mints an
  ordinary shared-instance cookie with a 15-minute lifetime. That cookie resolves through the same
  live account/role checks as a login cookie for REST and WebSocket; the handoff is not a second
  authorization path and cannot bypass the gate.
- `scripts/shared-instance/mcp-browser-session.mjs --acceptance` builds the shipped composition
  over a throwaway SQLite DB and a seeded test session, writes each grant to a private `0600` file,
  exchanges it, and drives a fresh isolated Playwright MCP profile over stdio with only the
  resulting HttpOnly cookie and the tab's CSRF copy in the throwaway profile's storage state. The
  profile, storage state and ticket files are deleted afterwards.
  `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence docs/evidence/shared-instance-headless-browser-session/latest.json`
  exits 0 only when the artifact shows the MCP/Playwright handshake, the Reader/Writer/Owner
  matrix, the 101 WebSocket handshake and the grant lifecycle, and contains no ticket, cookie,
  CSRF value, JWT, password or user-specific content.

### Live-origin mode (`--live`)

`--acceptance` builds a throwaway origin. `--live` connects the same isolated headless MCP
browser to an **explicitly selected, live public shared-instance origin** as the operator's
own current account and role, without copying a long-lived cookie/JWT into the MCP profile and
without a persistent test account.

```bash
node scripts/shared-instance/mcp-browser-session.mjs --live \
  --origin https://cloudpit.example.com \
  --session-path /session/<current-session-id> \
  --out docs/evidence/shared-instance-headless-browser-session/live-origin-latest.json
```

Operator flow:

1. The runner normalizes the origin (exact `https://host[:port]`, no credentials, path, query
   or fragment; loopback literals and dotted hostnames only) and starts a **loopback intake
   bound to `127.0.0.1` only**. It prints a per-run challenge and a browser snippet; nothing
   secret is printed.
2. In the tab that is **already signed in** at that origin, the operator runs the printed
   snippet. It mints a one-time grants ticket through the ordinary
   `POST /api/shared-instance/browser-session/grant` route and POSTs `{challenge, ticket}` to
   the loopback intake. The intake accepts the exact allowlisted browser `Origin` and the
   per-run challenge **once**, then refuses a foreign Origin, a wrong challenge, a malformed
   ticket, a replay and expiry.
3. The runner writes the ticket to a private `0600` file, exchanges it **itself** at
   `POST /api/shared-instance/browser-session/exchange` (so the ticket never enters MCP
   JSON-RPC, a URL, argv, the environment or a log), deletes the file, and puts only the
   short-lived HttpOnly cookie plus the tab's CSRF copy into the throwaway isolated profile.
4. A fresh Playwright MCP profile navigates to `/session/<id>`, reads
   `/api/shared-instance/session` (role must match the issuing grant), performs a real
   `GET /api/projects` read, and opens the `/ws` handshake (HTTP 101, no token query).

**Read-only by default.** Public inspection permits only `GET`/`HEAD`/`OPTIONS` and the
`chat.subscribe`/`activity.subscribe` read frames. Every non-safe REST method and every
mutating WS frame is refused **client-side before dispatch**, so the live origin sees zero
writes regardless of the issuing role. A mutation is possible only when the exact
`--allow-mutation METHOD:path` (or `--allow-frame <type>`) was confirmed for that run; there
is no blanket write switch. The run records only role/path/status/handshake facts.

Cleanup: the isolated profile, storage state and ticket file live under one temp root and are
deleted on every exit path (success and error); the intake is closed after one ticket. The
redacted artifact is validated by `--check-evidence`, which rejects any credential,
user-specific content, non-throwaway database, role mismatch, failed MCP handshake, missing 101
WebSocket, unexpected write or non-read-only default.

The integration criterion `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs`
drives this exact flow over an HTTPS test origin backed by a throwaway SQLite DB for Reader,
Writer and Owner, using real Playwright MCP. A real run against the deployed public origin can
only be initiated from the operator's own authenticated browser session; it is not reachable
from an executor that does not hold that session.

## Audit ledger

`shared_instance_approval_ledger` is an append-only SQLite table. Its `BEFORE UPDATE` and
`BEFORE DELETE` triggers abort, and the only write verb in the store is `insert`, which uses
`ON CONFLICT(idempotency_key) DO NOTHING`. Each row records the actor user id and role, capability,
surface, operation, target, decision, result, reason and idempotency key. It stores **no request
payload** (no tool input, message or answers), so an export cannot leak a prompt or a secret.

The same process-wide ledger (`approvalLedger`, `server/modules/auth/shared-instance/approval-ledger.ts`)
is written by every approval surface: the WebSocket `chat.permission-response` frame
(`approvals.decide.ws`) and the MCP `approval_answer` tool (`approvals.decide.mcp`). Two submissions
with one idempotency key apply exactly once — the second is recorded `idempotent` and the business
effect is not repeated. An auditor reads the rows with:

```js
approvalLedger.query({ actorUserId, target, since, until, limit });
approvalLedger.exportLedger({ target });
```

The REST provider-approvals mount (`/api/providers/:provider/approvals...`) is not classified for
shared-instance decisions, so under the shared-instance gate it is **default-denied** (`403`); the
supported decision surfaces are the WebSocket and MCP entries above. The approval digest read is
denied the same way until a row is declared for it — the inventory is the single place that
decides re-exposure.

## Single-user compatibility and migration

- Mode off: the shared-instance REST router and gate are not mounted, the WebSocket composition
  injects no gate, no cookie is set and no CSRF header is required. The legacy JWT login, token
  refresh and every existing write behave as before.
- The database migration only **adds columns** to the existing `users` table:
  `role TEXT NOT NULL DEFAULT 'owner'`, `status TEXT NOT NULL DEFAULT 'active'`,
  `session_version INTEGER NOT NULL DEFAULT 0`. It is idempotent; an existing single-user database
  keeps its one account and gains an `owner`/`active` row that the mode never reads while off.
- There is no data rewrite and no second database. Disabling the mode leaves those columns in
  place, ignored.
- A pre-existing single-user row is **accepted as a shared-instance login**: both login paths
  verify through one composite password verifier (`server/modules/auth/password/`) that accepts the
  legacy bcrypt (`$2a$`/`$2b$`/`$2y$`) format and the `scrypt$...` format written by
  `provision-accounts.mjs` and by Owner account creation. New writes are always scrypt; verification
  is read-only and does **not** automatically rehash a bcrypt row — whether and when to upgrade is
  an explicit decision left to a later step. Switching a live bcrypt database to
  `SHARED_INSTANCE=1` therefore no longer locks the original Owner out.
- A legacy JWT is not a shared-instance credential: in shared mode the protected `/api` surfaces
  resolve only the `cp_shared_session` cookie or a CLI/MCP bearer token. `/api/auth/*` keeps its
  existing public routes (status/register/login) so a rollback to single-user is unchanged.

## Explicit non-goals

No project ACL, no workspace or tenant partition, no per-project roles, no cross-instance sharing,
no Pitlane. The three roles are instance-wide, and the gate is deliberately coarse.

## Reproducible checks

```bash
# The full acceptance this Goal criterion runs: typecheck, npm test, the three-browser criterion.
node scripts/shared-instance/final-acceptance.mjs

# The three-browser Shared Instance acceptance on its own.
npx playwright test e2e/shared-instance-multi-browser.spec.ts

# Single-user default-mode regression.
npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts

# The entry audit and its negative controls.
node scripts/shared-instance/security-audit.mjs --check --write-doc docs/security/shared-instance-audit.md
node --test scripts/shared-instance/tests/security-audit.test.mjs
```

The browser criterion proves server-side denial, not hidden controls: each refusal is an HTTP
status with a stable error code (or a WebSocket `AUTHORIZATION_DENIED` frame) and each allowed
write is read back from the database.
