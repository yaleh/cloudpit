# Auth and access

*One account, one JWT, and an optional second lock on every API request.*

Cloudpit is a **single-user** application. The first registration creates the only account; later
registration attempts are refused. All browser and API access is then scoped to that account.

## Account lifecycle

| Step | Route | Behaviour |
| --- | --- | --- |
| Ask what the instance needs | `GET /api/auth/status` | `{needsSetup: boolean, isAuthenticated: false}` |
| Create the account | `POST /api/auth/register` | only while no user exists |
| Log in | `POST /api/auth/login` | returns `{success, user, token}` |
| Read the current user | `GET /api/auth/user` | requires `Authorization: Bearer <token>` |
| Refresh the token | `POST /api/auth/refresh` | requires a valid token |
| Log out | `POST /api/auth/logout` | clears the client session |

Registration rules, enforced server-side:

- `username` at least 3 characters, `password` at least 6. A shorter value is
  `400 AUTH_CREDENTIALS_TOO_SHORT`; a missing value is `400 AUTH_CREDENTIALS_REQUIRED`.
- A second registration is `403 AUTH_USER_ALREADY_CONFIGURED` (`User already exists. This is a
  single-user system.`). The check runs inside a transaction, so two concurrent first registrations
  cannot both win.
- The password is stored as a hash in `users.password_hash` inside `auth.db`; the plaintext is
  never written.

```bash
curl -fsS http://127.0.0.1:3001/api/auth/status
curl -fsS -X POST http://127.0.0.1:3001/api/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"change-me-now"}'
```

## Login and session tokens

`POST /api/auth/login` accepts `{username, password}` and answers a signed JWT valid for **7 days**.
Send it on every protected request:

```bash
TOKEN="$(curl -fsS -X POST http://127.0.0.1:3001/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"change-me-now"}' | jq -r .token)"

curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3001/api/projects
```

A wrong username or password is `401 AUTH_INVALID_CREDENTIALS`. A missing, expired or
invalid token is `401 AUTH_TOKEN_INVALID` with an `X-Auth-Error: invalid-token` response header.

Two details matter when debugging a session:

- **Auto-refresh.** A request whose token is past the halfway point of its lifetime is answered
  with a new token in the `X-Refreshed-Token` header. The browser stores it; a script that ignores
  the header still has the original 7-day token.
- **SSE exceptions.** EventSource cannot set headers, so the guarded SSE routes also accept
  `?token=<jwt>` as a query parameter. That token appears in access logs; prefer a header where
  the client supports one.

### Where the signing secret comes from

The server uses `JWT_SECRET` when it is set. Otherwise it generates one per installation and stores
it in the database (`app_config`), so a restart keeps existing sessions valid. Changing
`JWT_SECRET` invalidates every issued token immediately — that is the "sign out everywhere" switch.
The secret lives in `auth.db` when generated; it is part of the backup.

## Optional API key

Set `API_KEY` to require a second credential on every `/api` request:

```bash
API_KEY='a-long-random-value'
curl -fsS -H "x-api-key: $API_KEY" -H "Authorization: Bearer $TOKEN" \
  http://127.0.0.1:3001/api/projects
```

The check is mounted on `/api` only, before the auth router. `/health` is not behind it, so a
monitor does not need the key. A missing or wrong key is `401 {"error":"Invalid API key"}` — note
that this response is *not* the same shape as the JWT refusals.

Use the API key when the proxy or a second service forwards requests: it refuses traffic that
reaches the API without passing the intended front door, even if it somehow carries a user token.

## Remote access

`HOST` defaults to `0.0.0.0`, so the server accepts connections from any interface. For anything
reachable beyond `localhost`:

1. Terminate TLS at the reverse proxy (see [Deployment](./deployment.md#reverse-proxy)) and proxy
   `/`, `/api/`, `/ws`, `/shell` and the other socket paths to `127.0.0.1:3001`.
2. Keep the Node process bound to loopback. This is the one setting that makes "the proxy is the
   only entrance" true.
3. Set `API_KEY` as an additional gate if the proxy itself is shared.
4. Do not run with `VITE_IS_PLATFORM=true` unless a trusted front door has already authenticated
   the caller. In that mode the server resolves the first database user for every request and does
   not inspect a JWT at all.

WebSocket upgrades are authenticated through the same middleware as HTTP; an unauthenticated
`/ws` or `/shell` upgrade is refused before a socket is established. `docs/nginx-subpath-template.conf`
shows the `Upgrade` header mapping the proxy needs to preserve.

## Auth request log

Every request under `/api/auth/*` writes one secret-free line (timestamp, method, path, status,
ip, user agent) before the handler runs. Login failures and token refusals therefore leave a
server-side trace without ever logging a password or token. Denied token requests also log
`Auth rejected: reason=user-not-found path=… ip=… ua="…"` when the JWT points at a user that no
longer exists.

## Checklist for a new deployment

- [ ] `GET /api/auth/status` answers `needsSetup: true` on the empty instance.
- [ ] The first registration succeeds and a second one is refused with 403.
- [ ] `GET /api/projects` without a token is 401.
- [ ] The login page (not the workspace) renders after the account exists.
- [ ] If remote: TLS proxy configured, Node bound to `127.0.0.1`, optional `API_KEY` set.
- [ ] The generated `JWT_SECRET` (or the `auth.db` holding it) is in the backup.

## Related pages

- [Deployment](./deployment.md) — install, unit, reverse proxy.
- [Data and backup](./data-and-backup.md) — where the account and secret live.
- [API](../reference/api.md) — the full protected surface.
