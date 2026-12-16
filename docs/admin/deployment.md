# Deployment

*Install Cloudpit on a server and drive it from an empty data root to the login page.*

Cloudpit is a single Node.js process. It serves the built browser app, the REST API and the
WebSocket endpoints from one port (default `3001`). There is no separate database server: state is
one SQLite file, created on first start.

## Requirements

| Item | Value |
| --- | --- |
| Node.js | v22 or newer (`node --version`) |
| npm | ships with Node; used for install and upgrades |
| Disk | the SQLite database plus `assets/`; transcripts are written by the agent CLIs, not by this server |
| Coding-agent CLI | at least one of `claude`, `codex`, `cursor`, `opencode`, `codebuddy`, `dsh`, `agy` on the server's `PATH` (see [Providers](../reference/providers.md)) |
| systemd | optional; a user unit is provided for a persistent install |

## Install

### From npm

```bash
npm install -g @yalehwang/cloudpit
cloudpit
```

`cloudpit` with no arguments starts the server. It reads `.env` from the application root, then
the process environment (see [Configuration](../reference/configuration.md)).

### From a source checkout

```bash
git clone https://github.com/yaleh/cloudpit.git
cd cloudpit
npm ci
npm run build          # client bundle (dist/) + server bundle (dist-server/)
npm run server         # runs dist-server/server/index.js
```

`npm start` is `npm run build && npm run server`. `npm run server` does **not** build; run the
build first or the process exits with `MODULE_NOT_FOUND` for `dist-server/server/index.js`.

## First start: empty root to login page

The data root defaults to `~/.cloudpit` and the database to `~/.cloudpit/auth.db`. Both are created
on first start. Nothing is seeded.

1. Start the server:

   ```bash
   HOST=127.0.0.1 SERVER_PORT=3001 npm run server
   ```

2. Read the public health endpoint:

   ```bash
   curl -fsS http://127.0.0.1:3001/health
   ```

   It answers `{"status":"ok","timestamp":"…","installMode":"…","version":"…","buildSha":"…","builtAt":"…"}`.
   `buildSha`/`builtAt` come from `dist-server/build-info.json`; they are `null` only for a build
   that did not write that file.

3. Ask whether the instance has an account yet:

   ```bash
   curl -fsS http://127.0.0.1:3001/api/auth/status
   # {"needsSetup":true,"isAuthenticated":false}
   ```

4. Open `http://127.0.0.1:3001/` in a browser. With `needsSetup: true` the app renders the setup
   form: create the account, and the app moves to the login session for that user. On later loads
   the same URL renders the login form. See [Auth and access](./auth-and-access.md).

The server keeps running only while the process lives. For a permanent deployment use the unit
below.

## Persistent install with systemd (user unit)

The repository ships the unit and its installer:

- `scripts/systemd/cloudpit-server.service`
- `scripts/install-server-unit.sh` — installs the unit plus a per-host drop-in with
  `WorkingDirectory=` and the log path.

The unit runs `node dist-server/server/index.js`, sets `HOST=0.0.0.0`,
`SERVER_PORT=3001` and a V8 heap ceiling (`NODE_OPTIONS=--max-old-space-size=2048`), and restarts
on any exit (`Restart=always`, 5 starts / 60 s burst limit).

```bash
npm run build
bash scripts/install-server-unit.sh --check   # preflight only; writes nothing
bash scripts/install-server-unit.sh
systemctl --user daemon-reload
systemctl --user enable --now cloudpit-server.service
curl -fsS http://127.0.0.1:3001/health
```

The installer refuses before writing anything when the user manager's `PATH` has no `node` or
`claude`, when `node` resolves to `/usr/bin/node` instead of an nvm install, or when the `PATH`
carries plugin-cache bin directories. Those are deliberate: the unit inherits the user manager's
environment, and a frozen `PATH` would be baked into every session.

The drop-in writes standard output to `<checkout>/server.log`. Inspect it with:

```bash
tail -n 100 /path/to/checkout/server.log
```

## Reverse proxy

`docs/nginx-subpath-template.conf` is the maintained template. Two shapes are covered:

- **Root proxy** (`https://example.com/` → `http://127.0.0.1:3001/`).
- **Subpath proxy** (`https://example.com/ai/` → `http://127.0.0.1:3001/`). Nginx cannot put
  variables in `location` matchers, so changing `/ai` requires editing every line marked
  `[SUBPATH LITERAL]` in the template.

Regardless of path, proxy these to the server:

| Path | Why |
| --- | --- |
| `/` | the SPA, its assets and the login/setup screens |
| `/api/` | REST API (requires the `Upgrade` passthrough only for SSE routes; see the template) |
| `/ws` | chat streaming WebSocket |
| `/shell` | terminal WebSocket |
| `/plugin-ws/` | plugin WebSocket passthrough |
| `/voice-realtime` | Live Voice WebSocket |
| `/desktop-notifications` | desktop notification WebSocket |

The template sets `client_max_body_size 200m` because project file writes and attachment uploads
go through the same origin. It also maps `$http_upgrade` to `Connection: upgrade`, which is what
makes `/ws`, `/shell` and the other sockets survive the proxy.

Expose only the proxy. Binding the Node process to `127.0.0.1` (as in the first-start example)
means a direct `http://<host>:3001` cannot reach it from another machine.

## Verify the deployed instance

```bash
curl -fsS https://example.com/health
curl -s -o /dev/null -w '%{http_code}\n' https://example.com/api/projects
```

The second command must print `401`: the project API is behind the token guard, like the rest of
the application API. A `200` there means the auth middleware is not mounted and the deployment is
open. (`/health`, `/api/auth/*` and the token self-check `/api/oauth/token-info` are intentionally
not behind that guard; they carry their own credential or none.)

## Related pages

- [Auth and access](./auth-and-access.md) — accounts, tokens, remote access.
- [Data and backup](./data-and-backup.md) — what to copy and when.
- [Diagnostics](./diagnostics.md) — health endpoint, logs, and the diagnostics bundle.
- [Upgrading](./upgrading.md) — rebuild and restart without losing state.
- [Configuration](../reference/configuration.md) — every environment variable and settings file.
