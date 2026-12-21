# Configuration

*Every knob a deployment can set, where it is read, and when a change takes effect.*

Cloudpit reads configuration from four places:

1. `<app-root>/.env` — loaded at start-up, but **only for keys not already present in the
   environment**. A process environment wins over the file.
2. The process environment.
3. Command-line flags (`--port`, `--database-path`) on the `cloudpit` CLI.
4. JSON settings files under `~/.config/cloudpit/` (below).

Unknown keys are ignored. An invalid value in a settings file falls back to its default and is
reported in the server log; it never crashes the boot.

## Environment variables in `.env.example`

This table matches the shipped [`.env.example`](../../.env.example) one-for-one.

| Variable | Default | Read by | Notes |
| --- | --- | --- | --- |
| `SERVER_PORT` | `3001` | bootstrap | HTTP + WebSocket listener |
| `VITE_PORT` | `5173` | dev only | the Vite dev server; the built server does not use it |
| `HOST` | `0.0.0.0` | bootstrap | bind address; set `127.0.0.1` behind a proxy |
| `CLAUDE_CLI_PATH` | `claude` | Claude provider | path to the Claude Code CLI |
| `DATABASE_PATH` | `<data root>/auth.db` | bootstrap | the SQLite file; state directories resolve beside it |
| `CONTEXT_WINDOW` | `160000` | server | context-window size the server tells the client |
| `VITE_CONTEXT_WINDOW` | `160000` | client build | the same value compiled into the browser bundle |
| `SHARED_INSTANCE` | multi-user (unset/empty/unknown) | server boot | ADR-008 default; `1`/`true` also multi-user, `0`/`false` selects the one-release single-user escape hatch |
| `SHARED_INSTANCE_SESSION_SECRET` | unset (required in multi-user) | shared-instance boot | explicit HMAC key for the session cookie and browser-session tickets; no `JWT_SECRET` fallback, so a missing value refuses the boot |
| `VOICE_CLIENT_MODEL_DIR` | falls back to `SENSEVOICE_MODEL_DIR` | voice | directory holding `model.int8.onnx` and `tokens.txt`, served same-origin at `/voice-client/model` |
| `VOICE_REALTIME_SETTINGS_PATH` | unset | Live Voice | path to a `voice-realtime.settings.json`; read once per connection |
| `VOICE_REALTIME_CLOSING_TURN` | `silent` | Live Voice | `silent` sends no closing "OK"; `respond` restores the old behaviour; read at start-up |
| `VOICE_REALTIME_SLIM_SEND_TOOL` | `on` | Live Voice | `on` advertises the shorter `session_send` description; `off` restores the full shape |
| `VOICE_REALTIME_SUMMARY_MODEL` | unset | Live Voice | names the run-end summary side model; unset means no summary |
| `VOICE_REALTIME_RUN_END_ACK` | unset | Live Voice | `\|`-separated phrases spoken at run end; empty disables |
| `VOICE_SPEAKER_TRACKING` | `off` | Live Voice | `shadow` is the read-only measurement mode; unset/empty/`off` keeps it off |
| `VOICE_SPEAKER_MODEL_PATH` | unset | Live Voice | CAM++ ONNX file, only needed when shadow mode is requested without a path in the settings file |

A misspelt `VOICE_REALTIME_CLOSING_TURN` falls back to the default **and is logged**, so it cannot
silently pass for a rollback. Two voice knobs (`VOICE_REALTIME_CLOSING_TURN`,
`VOICE_REALTIME_SLIM_SEND_TOOL`) are read at start-up: change them and restart.

## Variables read by the server but not listed in `.env.example`

| Variable | Default | Purpose |
| --- | --- | --- |
| `CLOUDPIT_HOME` | `~/.cloudpit` | data root; `~CLOUDPIT_HOME` is expanded, a legacy `CLOUDCLI_HOME` alone no longer selects it |
| `SERVER_SETTINGS_PATH` | `~/.config/cloudpit/server.settings.json` | explicit server settings file; read and written in place |
| `JWT_SECRET` | generated per installation, stored in `auth.db` | signing key for session tokens; changing it signs everyone out |
| `API_KEY` | unset | when set, every `/api` request must carry `x-api-key` |
| `PORT` | unset | legacy alias for `SERVER_PORT` (the CLI honours it when `SERVER_PORT` is unset) |
| `MCP_ENABLED` | unset (closed) | `1/true/yes/on` mounts the `/mcp` gateway; any other value, including a typo, keeps it closed and is logged |
| `PUBLIC_BASE_URL` | unset | public origin for MCP OAuth discovery; must be `https://…` or `http://localhost`/`http://127.0.0.1` |
| `MCP_ACCESS_TOKEN_TTL_SEC` | `3600` | MCP OAuth access-token lifetime |
| `MCP_REFRESH_TOKEN_TTL_DAYS` | `30` | MCP OAuth refresh-token lifetime |
| `SENSEVOICE_MODEL_DIR` | unset | on-host recogniser directory; also the fallback for `VOICE_CLIENT_MODEL_DIR` |
| `VOICE_CAPTURE_DIR` | `voice-data/…` beside the database | where recordings are written |
| `VOICE_DATA_DIR` | `<database dir>/voice-data` | server-side voice settings |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude transcripts and user settings |
| `CODEX_HOME` | `~/.codex` | Codex rollouts and config |
| `QUAY_FLEET_HOME` | unset | fleet state for the Quay workspace |
| `DEBUG_AGENT` | unset | `1/true/yes/on` enables the scenario debug agent (it is structurally absent otherwise) |
| `DEBUG_AGENT_HOME` | unset | fixture root for the debug agent; **required** when `DEBUG_AGENT` is enabled |
| `VITE_IS_PLATFORM` | unset | `true` puts the server in platform mode: the first database user authenticates every request, no JWT |
| `NODE_OPTIONS` | unset | the shipped unit sets `--max-old-space-size=2048` as a heap ceiling |

Test-only variables (for example the `*_ACCEPTANCE*`, `FX_*` and budget knobs in the server tree)
are not deployment configuration; do not set them in production.

## Settings files

### `~/.config/cloudpit/server.settings.json`

Read **once at boot**; an edit takes effect after a restart. Every key is optional and an omitted
key keeps its shipped default. `SERVER_SETTINGS_PATH` points the server at another file.

| Block | Keys (examples) | Effect |
| --- | --- | --- |
| `residentRestore` | `enabled`, `max`, `maxAgeMs` | bring resident sessions back after a restart |
| `observation` | `wallLimit`, `viewEvents.enabled`, `viewEvents.path`, `sessionDigest.*` | observation wall cap and the local view-event log |
| `initiative` | `auditRatio` | how many liaison self-decisions the cockpit spot-checks |
| `cockpit` | `enabled`, `fixtureCards`, `fleetCards.enabled`, `fleetCards.ttlMs`, `sessionStart.{lifecycleMode,permissionMode,model,effort}`, `counterVoice.*` | the experimental cockpit surface; `enabled` ships `false` |
| `codex.mcpGateway` | `enabled`, `url`, `tokenFile` | hand a resident Codex child this server's `/mcp` gateway; ships off |
| `quay.entrypoints` | `{ "<absolute project root>": "<absolute quay bin>" }` | per-project Quay CLI override |
| `architecture.refresh` | `cliPath`, `timeoutMs`, `memoryLimitMb`, `defect` | the Architecture tab's manual re-analysis |

The shipped template is [`config/server.settings.example.json`](../../config/server.settings.example.json).
Its `_`-prefixed keys are comments and are ignored.

### Provider and feature settings

| File | Written from | Read when |
| --- | --- | --- |
| `~/.config/cloudpit/codex.settings.json` (+ `codex.secrets/<providerId>.token`) | Settings → Agents → Codex model providers | at spawn time; an edit reaches the next launch |
| `~/.config/cloudpit/agy…` endpoint file (+ `agy.secrets/`) | Settings → Agents → agy custom endpoint | at spawn time |
| `voice-realtime.settings.json` named by `VOICE_REALTIME_SETTINGS_PATH` | copied from `config/voice-realtime.settings.example.json` | once per connection |
| `inference.settings.json`, `reply-suggestions.settings.json`, `task-history-report.settings.json` | their Settings pages, or a copied `config/*.example.json` | per feature; see the example file's own comments |

Secrets written by these surfaces live in the same directory (`codex.secrets/`, `agy.secrets/`)
with restrictive permissions, or in `auth.db`; they are never put in the server settings file.

## Precedence and reload

| Surface | Precedence | Reload |
| --- | --- | --- |
| data root | `DATABASE_PATH` / `CLOUDPIT_HOME` env → default | restart |
| settings file | `SERVER_SETTINGS_PATH` → `~/.config/cloudpit/server.settings.json` | restart (server), next connection (voice) |
| port / host | CLI flag → env → default | restart |
| provider files | the Settings UI → the file on disk | next launch/connection |

`.env` is a convenience for a supervised process. The systemd unit deliberately sets only
`HOST`, `SERVER_PORT` and `NODE_OPTIONS`; anything else belongs in the user manager environment or
in the settings files.

## Verify the resolved configuration

```bash
cloudpit status
```

It prints the installation directory, the resolved database path and whether it exists, the
effective `SERVER_PORT`, `DATABASE_PATH`, `CLAUDE_CLI_PATH`, `CONTEXT_WINDOW`, the Claude projects
folder, and the `.env` file the application root resolves. Compare that output with
`/health` — the version and the paths should describe the same installation.

## Related pages

- [Deployment](../admin/deployment.md) — install and the unit.
- [Providers](./providers.md) — the capability matrix and provider files.
- [Data and backup](../admin/data-and-backup.md) — the paths these settings point at.
