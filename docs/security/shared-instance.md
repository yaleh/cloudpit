# Shared Instance: multi-user mode

Cloudpit is moving to a **shared multi-user workspace** as its default (ADR-008): one SQLite file,
three local roles — Reader, Writer and Owner — behind one server-side authorization gate. Projects,
sessions, historical transcripts and live output are **shared**; there is no per-user project or
session visibility ACL, and no project ACL, workspace, tenant partition or Pitlane is part of the
mode. Only personal state (tokens, credentials, drafts, preferences, notifications) is isolated per
account.

> **Decision vs running code.** This page states the decision recorded in ADR-008. Until the
> default-flip task in GOAL-070 lands, the running code still resolves an unset `SHARED_INSTANCE`
> to single-user; the table below keeps both readings separate on purpose.

- Enablement and operating steps: [Shared Instance operations](../operations/shared-instance.md)
- The independent entry audit and its negative controls:
  [shared-instance-audit.md](shared-instance-audit.md),
  [shared-instance-entry-audit.md](shared-instance-entry-audit.md)
- The executable machine record: `docs/security/shared-instance-entry-inventory.json`

## Enablement

| `SHARED_INSTANCE` | Mode (ADR-008 decision) | Running code today |
| --- | --- | --- |
| unset, empty, anything else | **multi-user (default)** | single-user |
| `1` or `true` (trimmed, case-insensitive) | multi-user | shared instance |
| `0` or `false` (trimmed, case-insensitive) | single-user escape hatch, at least one release | single-user |

The switch is read by `isSharedInstanceEnabled()` in
`server/modules/auth/shared-instance/mode.ts` on every call, so it must be set on the **server
process**. It is not a UI toggle and it cannot be turned on per request.

**Session secret.** Multi-user cookies and browser-session tickets are signed with an HMAC key
that must come from an explicit `SHARED_INSTANCE_SESSION_SECRET`. The decision removes the legacy
`JWT_SECRET` fallback: an unset secret is a startup error in multi-user mode, not a silent reuse of
the JWT key. (The running code still falls back today; the flip task changes it.)

When the mode is off, `mountSharedInstanceRestGate` mounts nothing
(`server/modules/auth/shared-instance-rest-wiring.ts`) and the existing JWT middleware, login flow,
writes and absence of CSRF are byte-for-byte what they were. That is the escape-hatch path, not the
default.

## Shared workspace, personal state

The workspace is one shared object graph. Who may see a project, session or transcript is the role
matrix, not a per-user filter:

- Reader: browse shared projects/sessions/history/live output and necessary metadata.
- Writer: everything a Reader may do, plus the project/session/message/file/terminal operations the
  app already allows.
- Owner: everything a Writer may do, plus account/role/revocation management.

Personal state is the exception and is scoped to the signed-in account: CLI/MCP tokens, OAuth
grants, API keys and credentials, push subscriptions, drafts, notification and user preferences,
and device state. A Reader manages their own personal state (`personal.manage`) but cannot read or
change another account's. There is no per-project role, tenant, workspace partition or
cross-instance sharing.

## First Owner, startup preflight and account provisioning

A fresh database has no shared-instance account, and there is **no public "first account is
Owner" route** — on an exposed host that would let anyone claim the role. In multi-user mode the
server must fail closed at startup unless `DATABASE_PATH` is readable (with the additive migration
applied) and at least one `role = 'owner'`, `status = 'active'` account exists. The failure message
must name the provision command. Provision out of band with the shipped account service:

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
| `reader` | browse projects, sessions, historical transcripts, the read-only live output and necessary metadata, exactly the `READER_WHITELIST` operations; manage its **own** account state (`personal.manage`: tokens, credentials, push, preferences, notification switches) |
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

## Settings → API, provider and instance surfaces

The rest of the Settings page is classified per shape too, by capability domain
(`rest-inventory-settings.ts`, composed by `rest-inventory.groups.ts`). There is no mount-wide
allow: an unlisted method or path falls through to the mount's default-deny row and is refused
as `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.

- **Personal, every role (`personal.manage`, own account only).** Access tokens
  (list/issue/revoke), GitHub credentials (list/create/delete/toggle), the public push key and
  the caller's own push subscription, user preferences, onboarding completion, git identity, the
  Settings → Notifications switches (`notificationPreferences.write`, moved here from
  `message.write`) and — with the app-UI parity pass below — the observation seen cursor, watch
  pins and view-event batch (`personal.observation.*`, `viewEvents.record`, all moved here from
  `message.write`). The gateway status and the tool-call audit are `metadata.read`. Every handler
  derives its subject from the authenticated principal; no request carries another account's id.
  Composer drafts stay `message.write` (Writer+) because a draft is shared session state.
- **Provider, Writer+Owner.** Codex model-provider import/save/test, the agy custom endpoint,
  agy service profiles, dsh profiles, inference profiles and every registered generic provider
  surface (today CodeBuddy's `models` panel). Settings reads are `metadata.read`; writes and the
  real connection probes are `providers.manage`.
- **Instance, Owner (`settings.manage`).** Cockpit session-start GET/PUT/PATCH, remote access
  status/config/config-test/connect/poll/disconnect, diagnostics features/recent-failures/bundle/
  logs-sources/logs, system update and deploy, plugin management and the browser-use
  settings/runtime install. The deploy-readiness read is server metadata, as are the browser-use
  status/settings/sessions reads (the app-UI parity pass below re-decided the settings read from
  Owner-only to metadata); a read that would reveal a configured secret stays Owner-only.

The real `createSettingsRouter` stack is walked by
`server/modules/settings/tests/shared-instance-settings-route-coverage.test.ts`: every enumerated
route (including the generically mounted provider surface) must name a catalogued operation, and a
fixture surface with an unlisted `mountPath` reds the criterion.

## App UI surfaces (architecture, cockpit cards, git, worktrees, observation, plugins, browser-use)

The remaining non-settings UI was default-denied. `rest-inventory-app.ts` (composed by
`rest-inventory.groups.ts` BEFORE the settings family, so its browser-use re-decision wins) names
every shape those routers serve, one row per method + path:

- **Reader browse reads.** The architecture `POST /graph`, `/mentions` and `/search` are reads
  (`projects.detail`) despite the method; `GET /refresh/status` is `metadata.read`. The worktrees
  list is `projects.detail`; the observation wall, plugin manifest/asset bytes and the
  browser-use status/settings/sessions reads are `metadata.read`.
- **Writer (`project.write`, `message.write`, `session.write`).** Architecture refresh, every git
  panel mutation (init/initial-commit/commit/stage/unstage/revert-local-commit/checkout/
  create-branch/delete-branch/generate-commit-message/fetch/pull/push/publish/discard/
  delete-untracked) and worktree create/open/merge/remove are `projects.update`. Cockpit
  `POST /confirm` is `approvals.decide.rest`; `POST /dismiss` and `/feedback/resend` are the
  narrow `cockpit.cards.act`. Browser-use session stop/delete is `sessions.update`.
- **Owner (`settings.manage`).** Plugin install/update/enable/uninstall and browser-use
  `PUT /settings` + `POST /runtime/install`.
- **Explicitly denied.** `/:name/rpc/*` proxies arbitrary plugin server code, so a named
  catch-all row keeps every method refused (`operation: null`) instead of widening the mount.
  `/api/browser-use-mcp` is untouched, and `GET /api/notifications/*` has no SPA caller in the
  client endpoint census, so that mount keeps its default-deny fallback (`operation: null`) —
  recorded here rather than guessed into a row.

The real router walk (`server/modules/auth/tests/shared-instance-app-ui-route-coverage.test.ts`)
mounts the shipped factories for all seven mounts and requires every actual `method + path` to be
classified or explicitly denied; a fixture unlisted route reds the criterion.

## Browser sessions, CSRF and tokens

**Session cookie.** A successful `POST /api/shared-instance/login` sets `cp_shared_session`:
`HttpOnly`, `SameSite=Strict`, `Path=/`, seven-day `Max-Age`, and `Secure` when
`NODE_ENV === 'production'`. The cookie carries the user id, the account's current
`session_version` and a CSRF secret, signed with HMAC-SHA256.

**CSRF.** Every unsafe request authenticated by the cookie must carry the `x-csrf-token` header
whose value the server returned at login. A missing or wrong token is `403`
`SHARED_INSTANCE_CSRF_INVALID`, refused before the handler. A bearer token is an explicit header,
not ambient browser state, so it needs no CSRF token.

**Session bootstrap (`GET /api/shared-instance/session`).** While the cookie is valid the route
answers `200 { success: true, principal, user, role, csrfToken }` with `Cache-Control: no-store`:
the public account, its role, and the `csrfToken` THIS cookie session was signed with (the same
value the login answer carried). A second tab, a tab whose `sessionStorage` was discarded under
mobile memory pressure, or a reload therefore adopts the session straight from the cookie instead
of being asked for the password again — the old "another tab must sign in again" behavior is gone.
This is not a second credential path: the cookie is `HttpOnly` + `SameSite=Strict`, so a cross-site
request cannot present it and the same-origin policy keeps another origin from reading the body.
The `csrfToken` is not the session credential (an XSS already holds the same-origin cookie), and a
bearer/CLI/MCP caller (`authMethod !== 'session'`) receives the identity but no `csrfToken`.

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
  ordinary shared-instance cookie whose lifetime is the tier recorded on the grant: **15 minutes**
  by default, or **at most 7 days** when the approving user explicitly remembered the browser
  (see "Remembered browser lifetime" below). That cookie resolves through the same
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

### Live-origin mode (`--live`, server-mediated device flow)

`--acceptance` builds a throwaway origin. `--live` connects the same isolated headless MCP
browser to an **explicitly selected, live public shared-instance origin** as the operator's
own current account and role, without copying a long-lived cookie/JWT into the MCP profile,
without a persistent test account, and without a loopback intake or SSH tunnel.

```bash
node scripts/shared-instance/mcp-browser-session.mjs --live \
  --origin https://cloudpit.example.com \
  --session-path /session/<current-session-id> \
  --out docs/evidence/shared-instance-headless-browser-session/device-flow-latest.json
```

The transport is a server-mediated Device Authorization Grant (`gap-shared-instance-mcp-device-flow`):

- `POST /api/shared-instance/device/authorize` (public, rate-limited per source) starts one
  request for an exact `https://host[:port]` origin and `/session/<id>` path plus the declared
  policy. It returns a high-entropy **device code** (kept only as a SHA-256 hash, never printed)
  and a short human **user code** (also hash-only) with a verification URI on that same origin.
  A request lives at most **ten minutes**.
- The runner polls `POST /api/shared-instance/device/token` on the SAME public HTTPS origin. A
  pending answer is `authorization_pending`; polling faster than the advertised interval is
  `slow_down` (the interval grows); denial, revocation, expiry and a consumed request are stable
  terminal refusals. Nothing depends on a two-minute intake budget.
- The operator opens the printed verification URI in the tab that is **already signed in** and
  enters the user code. `POST /api/shared-instance/device/lookup` shows the literal origin,
  session path, approving role, the read-only default (plus any declared write opt-in) and the
  two lifetimes an approval may grant; `POST /api/shared-instance/device/decision` approves or
  denies. Both require the ordinary
  session cookie plus CSRF, and both label the request as the caller's own account: the body
  cannot name a user or a role, and a request whose recorded origin differs from the browser's
  `Origin` header is refused before any decision. One approval only; another account cannot
  read or decide an approval it did not make.
- On approval the runner retrieves **ONE** existing short-lived role-bound handoff ticket from
  the token endpoint (single conditional update; a second retrieval is refused), writes it to a
  private `0600` file, exchanges it itself at
  `POST /api/shared-instance/browser-session/exchange`, deletes the file, and puts only the
  short-lived HttpOnly cookie plus the tab's CSRF copy into the throwaway isolated profile.
  The ticket, device code, cookie and CSRF value never enter a URL, argv, the environment, MCP
  JSON-RPC or a log. A disabled account, or a role/`session_version` change after approval,
  refuses the pending retrieval.

The device code, user code, approval and retrieval rows hold hashes only; a database read
cannot replay either code. `POST /api/shared-instance/device/revoke` lets the runner cancel a
request it no longer needs.

**Remembered browser lifetime** (`gap-shared-instance-device-flow-remembered-browser`). The
fifteen-minute ceiling is a default, not the only tier. On the authorization page the user sees
the approving role and the lifetime that will be issued, and an **unchecked** "Remember this MCP
browser for 7 days" control. Approving with the tick sends `remember: true` and grants a session
of at most **7 days** (604800 seconds); approving without it — or approving through the direct
`/browser-session/grant` route, whose body is ignored — grants the standard **15 minutes**.

- The lifetime is decided server-side at approval and written to the one-time grant
  (`session_ttl_ms`); the unauthenticated exchange reads it and has no lifetime input, so a runner
  cannot choose, request or upgrade its own session. A stored value outside the two tiers is read
  as the standard tier.
- A non-boolean `remember` is a `400 SHARED_INSTANCE_DEVICE_DECISION_INVALID` and writes no
  decision.
- A remembered cookie is an ordinary session: `HttpOnly`, `SameSite=Strict`, `Secure` in
  production. Logout, a `session_version` bump (revocation or password change), a role change, an
  account disable, or the seven-day expiry all end it through the same live checks as a normal
  login. The grant itself still expires within fifteen minutes, so a remembered approval cannot be
  redeemed late.
- Evidence artifacts record only the lifetime/Max-Age and role; the cookie, CSRF token, device
  code, user code and password are never written to logs or evidence.

**Read-only by default.** Public inspection permits only `GET`/`HEAD`/`OPTIONS` and the
`chat.subscribe`/`activity.subscribe` read frames. Every non-safe REST method and every
mutating WS frame is refused **client-side before dispatch**, so the live origin sees zero
writes regardless of the approving role. A mutation is possible only when the exact
`--allow-mutation METHOD:path` (or `--allow-frame <type>`) was shown on the approval page and
confirmed for that run; there is no blanket write switch. The run records only
role/path/status/handshake/poll facts.

Cleanup: the isolated profile, storage state and ticket file live under one temp root and are
deleted on every exit path (success and error); no listener is left open. The redacted artifact
is validated by
`node scripts/shared-instance/mcp-browser-session.mjs --check-evidence docs/evidence/shared-instance-headless-browser-session/device-flow-latest.json`,
which rejects any credential, user-specific content, non-throwaway database, role mismatch,
failed MCP handshake, missing 101 WebSocket, unexpected write, non-read-only default, a
loopback-intake section, an SSH-tunnel requirement or an unconfirmed write opt-in.

The integration criterion `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs`
drives this exact flow over an HTTPS test origin backed by a throwaway SQLite DB for Reader,
Writer and Owner, using real Playwright MCP. A real run against the deployed public origin can
only be initiated from the operator's own authenticated browser session; it is not reachable
from an executor that does not hold that session.

### Persist mode (`--persist-profile`, remembered MCP browser)

The daily MCP server keeps a **persistent** Playwright profile (`--user-data-dir`), so a
throwaway profile that is deleted on exit leaves it signed out. Persist mode writes an approved
session cookie into that named profile once, so a freshly started MCP browser opens session pages
already signed in — no password, no copied cookie, no test account.

```bash
node scripts/shared-instance/mcp-browser-session.mjs --live \
  --origin https://cloudpit.example.com \
  --session-path /session/<current-session-id> \
  --persist-profile ~/.cache/ms-playwright-mcp/mcp-chrome-<hash> \
  --out docs/evidence/shared-instance-headless-browser-session/persist-latest.json
```

Find the profile with `ps -o args= -C node | grep -o -- '--user-data-dir[= ][^ ]*'` (the MCP
server's launch arguments); by default it is `~/.cache/ms-playwright-mcp/mcp-chrome-<hash>`.

- **Consent.** Persist mode only reuses a normal device-flow approval. On the authorization page
  the operator approves as their own account and role; ticking **"Remember this MCP browser for
  7 days"** grants the remembered (seven-day) tier, approving without it grants the standard
  fifteen-minute tier. A runner cannot choose, request or upgrade its own lifetime.
- **What it writes.** After the exchange, the runner launches the named profile as a persistent
  Chromium context, hands the exchanged HttpOnly cookie to `addCookies` (`HttpOnly`,
  `SameSite=Strict`, `Secure`), reads it back to prove the attributes and expiry, and closes the
  context so the cookie is flushed. This is the **only** profile state it changes: it adds one
  cookie and touches nothing else. The cookie value stays in process memory — never in argv, the
  environment, MCP JSON-RPC, a log, or the evidence artifact (which records only
  `profilePersisted`, the expiry/Max-Age and the `remembered` flag).
- **Profile lock / restart.** A profile currently held by a running browser is refused with the
  stable `PROFILE_IN_USE` code before anything is written; no lock file is deleted or rewritten.
  The holder is decided from `SingletonLock` itself (a symlink to `<hostname>-<pid>`): only a
  live same-host pid counts. A **dangling** lock — its pid is gone — is stale, and so are the
  `SingletonSocket` / `SingletonCookie` leftovers beside it; they need **no manual deletion**,
  and Chromium reclaims them on launch. To apply the change against a genuinely live holder,
  close the MCP browser (or stop the MCP server), rerun the command, then restart the MCP server
  on the same profile.
- **Revocation.** A persisted cookie is an ordinary shared-instance session: logout, a
  `session_version` bump (revocation or password change), a role change, an account disable, or
  expiry (seven days remembered / fifteen minutes standard) ends it through the same live checks
  as a normal login. Re-mint by approving a new device request.

`--acceptance`, `--check-evidence`, and the read-only default are unchanged: without
`--persist-profile` the runner still builds a throwaway isolated profile and deletes it, and the
persist artifact is validated by `--check-evidence` exactly like the device-flow artifact (any
cookie-shaped value or `cookie`/`secret`/`token` key reds it).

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

## Single-user escape hatch and migration

- Mode off (`SHARED_INSTANCE=0`/`false`, the escape hatch): the shared-instance REST router and gate
  are not mounted, the WebSocket composition injects no gate, no cookie is set and no CSRF header is
  required. The legacy JWT login, token refresh and every existing write behave as before. This path
  is kept for at least one release after the default flips; it is not a supported long-term second
  mode.
- The database migration only **adds columns** to the existing `users` table:
  `role TEXT NOT NULL DEFAULT 'owner'`, `status TEXT NOT NULL DEFAULT 'active'`,
  `session_version INTEGER NOT NULL DEFAULT 0`. It is idempotent; an existing single-user database
  keeps its one account and gains an `owner`/`active` row that the mode never reads while off.
- There is no data rewrite and no second database. Disabling the mode leaves those columns in
  place, ignored.
- **Back up `auth.db` with its `-wal` and `-shm` siblings** before a flip or rollback: a copy of the
  main file alone can miss writes still in the WAL.
- A pre-existing single-user row is **accepted as a shared-instance login**: both login paths
  verify through one composite password verifier (`server/modules/auth/password/`) that accepts the
  legacy bcrypt (`$2a$`/`$2b$`/`$2y$`) format and the `scrypt$...` format written by
  `provision-accounts.mjs` and by Owner account creation. New writes are always scrypt; verification
  is read-only and does **not** automatically rehash a bcrypt row — whether and when to upgrade is
  an explicit decision left to a later step. Switching a live bcrypt database to
  `SHARED_INSTANCE=1` therefore no longer locks the original Owner out.
- **Legacy JWT disposition (escape hatch only).** A legacy JWT is not a multi-user credential: in
  multi-user mode the protected `/api` surfaces resolve only the `cp_shared_session` cookie or a
  CLI/MCP bearer token, and the WebSocket upgrade resolves that same shared Principal (the legacy
  JWT resolves none). The legacy router is **mount-conditional** at composition time
  (`server/modules/auth/auth.module.ts` → `createAuthRouter({ mountLegacyCredentialRoutes })`):
  with `SHARED_INSTANCE=1` only `GET /api/auth/status` is registered — the credential-free reading —
  and `register`/`login`/`refresh`/`user`/`logout`/`password` are **not mounted at all**, so they
  answer 404 (the shared gate's public `/api/auth` handover finds no handler). There is no public
  "first account becomes Owner" route; the Owner is provisioned out of band (ADR-008 §4), and
  `/api/auth/register` stays 404 before and after provisioning. `SHARED_INSTANCE=0` keeps today's
  routes byte-for-byte. The server test suite pins the escape hatch explicitly
  (`scripts/server-suite.sh` exports `SHARED_INSTANCE=0`) so the single-user corpus does not depend
  on which side of the default flip the tree is on; multi-user test files set `SHARED_INSTANCE=1`
  at their own top.

## Explicit non-goals

No per-user project or session visibility, no project ACL, no workspace or tenant partition, no
per-project roles, no cross-instance sharing, no Pitlane. The workspace is shared and the three
roles are instance-wide, so the gate is deliberately coarse.

## Reproducible checks

```bash
# The full acceptance this Goal criterion runs: typecheck, npm test, the three-browser criterion.
node scripts/shared-instance/final-acceptance.mjs

# The three-browser Shared Instance acceptance on its own.
npx playwright test e2e/shared-instance-multi-browser.spec.ts

# The single-user escape-hatch regression (SHARED_INSTANCE=0 / unset until the flip lands).
npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-single-user.test.ts

# AC-560: the legacy JWT router is mount-conditional (multi-user 404 vs SHARED_INSTANCE=0 200).
npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts

# The entry audit and its negative controls.
node scripts/shared-instance/security-audit.mjs --check --write-doc docs/security/shared-instance-audit.md
node --test scripts/shared-instance/tests/security-audit.test.mjs
```

The rollback rehearsal and its real readings are in
`docs/evidence/shared-instance-default-migration/rollback-exercise.json` (and summarized in the
[operations runbook](../operations/shared-instance.md#roll-out-the-default-flip)).

The browser criterion proves server-side denial, not hidden controls: each refusal is an HTTP
status with a stable error code (or a WebSocket `AUTHORIZATION_DENIED` frame) and each allowed
write is read back from the database.
