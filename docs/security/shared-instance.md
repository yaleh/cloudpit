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
