# API

*The REST and WebSocket entry points the browser (and a script) uses.*

The server listens on one port (`SERVER_PORT`, default `3001`) and serves the SPA, the REST API
and the WebSocket endpoints from it. There is no version prefix: routes are mounted at their
documented path.

## Authentication

| Surface | Credential |
| --- | --- |
| `GET /health` | none |
| `/api/auth/status`, `/api/auth/register`, `/api/auth/login` | none |
| everything else under `/api` | `Authorization: Bearer <jwt>` from login |
| all `/api` when `API_KEY` is set | additionally `x-api-key: <API_KEY>` |

EventSource-based SSE routes accept `?token=<jwt>` because that client cannot set headers. See
[Auth and access](../admin/auth-and-access.md) for token lifetime and the auto-refresh header.

## Response shapes

Successful JSON routes return the standard envelope:

```json
{ "success": true, "data": { } }
```

Errors raised through `AppError` return the matching HTTP status and:

```json
{ "success": false, "error": { "code": "UNSUPPORTED_PROVIDER", "message": "Unsupported provider \"nope\"." } }
```

A few older routers (git, file-tree, the auth middleware's 401s, the API-key refusal) answer
`{ "error": "…" }` without the envelope, and the auth router returns its payloads unwrapped
(`{success,user,token}` from login/register, `{user}` from `GET /api/auth/user`,
`{needsSetup,isAuthenticated}` from status). Clients should branch on the HTTP status, not on the
presence of `success`.

`GET /api/diagnostics/bundle` is the one non-JSON success response: `text/plain; charset=utf-8`.

## REST mounts

Every mount below is protected unless the auth column says otherwise.

| Mount | Purpose | Representative routes |
| --- | --- | --- |
| `/health` | liveness + build identity (public) | `GET /health` |
| `/api/auth` | single-user account (public) | `GET /status`, `POST /register`, `POST /login`, `GET /user`, `POST /refresh`, `POST /logout` |
| `/api/projects` | project and session index | `GET /`, `GET /archived`, `GET /:projectId/sessions`, `POST /create-project`, `PUT /:projectId/rename`, `DELETE /:projectId` |
| `/api/maintenance/projects` | cleanup census and jobs | `GET`, `POST /preview`, hide/delete jobs |
| `/api/file-tree` | read/write project files | tree, file content, write |
| `/api/assets` | chat attachments | `POST /` upload, `GET /:filename` |
| `/api/git` | status, diff, commit, branches | git operations on the project |
| `/api/worktrees` | git worktree management | list/create/remove |
| `/api/providers` | agents, models, sessions | `GET /capabilities`, `GET /:provider/capabilities`, `GET /:provider/auth/status`, `GET /:provider/models`, `POST /sessions`, `GET /sessions/running`, `GET /sessions/:id/messages` |
| `/api/session-hosts` | resident host lifecycle | `GET /`, `GET /:sessionId`, `POST /:sessionId/start`, `POST /:sessionId/close` |
| `/api/sessions` | activity snapshot protocol | `GET /:sessionId/activity` |
| `/api/settings` | user and server settings | credentials, notifications, push, MCP gateway/audit, access tokens, cockpit session start, Codex providers, agy endpoint |
| `/api/settings/features` | boot-time feature switches | `GET /` (today: cockpit on/off) |
| `/api/user` | profile and preferences | `GET/PATCH /preferences`, `GET /git-config`, `POST /complete-onboarding` |
| `/api/diagnostics` | operator diagnostics | `GET /features`, `/recent-failures`, `/bundle`, `/logs/sources`, `/logs` |
| `/api/system` | update/deploy | `POST /update`, `GET /deploy-readiness`, `POST /deploy` |
| `/api/notifications`, `/api/notices` | notification channels and dismissible notices | list/read/dismiss |
| `/api/oauth` | personal access token self-check and OAuth clients | `GET /token-info`, `POST /clients` |
| `/api/plugins` | plugin assets and services | list, asset serving |
| `/api/browser-use`, `/api/browser-use-mcp` | browser sessions and the MCP bridge | start/stop, MCP stdio bridge |
| `/api/architecture` | session/project architecture graph | refresh, graph reads |
| `/api/reply-suggestions` | composer suggestion drafts | `POST /draft`, diagnostics |
| `/api/voice` | voice config and transcription | `GET /health`, `GET/PUT /config`, `POST /transcribe`, `POST /tts` |
| `/api/quay` | Quay task board workspace | fleet summary, project status/snapshot, initiatives |
| `/api/cockpit/cards` | cockpit cards | `GET /`, `GET /:id/brief`, `POST /confirm`, `POST /dismiss` |
| `/api/liaison`, `/api/scheduled-messages` | session-to-session delivery, timers | send, schedule, cancel |
| `/api/taskmaster`, `/api/commands` | TaskMaster integration and command discovery | list/run |
| `/mcp` | the MCP gateway (OAuth or `ccp_` token); mounted only when `MCP_ENABLED` is truthy | streamable HTTP MCP endpoint |

The provider mount is the one to read first when adding a client: model catalogs, auth status and
session history all live there. See [Providers](./providers.md) for the capability semantics.

## WebSocket endpoints

One WebSocket server upgrades requests by pathname. Unknown paths are closed.

| Path | Protocol |
| --- | --- |
| `/ws` | chat: `chat.send`, `chat.abort`, `chat.subscribe`, `chat.permission-response`; server pushes sequenced stream frames, errors and completion |
| `/shell` | terminal PTY: open/resize/input, reconnect buffer |
| `/plugin-ws/:pluginName` | proxy to the plugin's own `ws://127.0.0.1:<port>/ws` |
| `/voice-realtime` | Live Voice audio relay |
| `/desktop-notifications` | desktop notification delivery |

Authentication runs during the upgrade through the same middleware as HTTP. A missing or invalid
token refuses the upgrade; there is no unauthenticated socket. Proxy configurations must forward
`Upgrade`/`Connection` headers (see [Deployment](../admin/deployment.md#reverse-proxy)).

## Verify the surface on a running instance

```bash
# public
curl -fsS http://127.0.0.1:3001/health
curl -fsS http://127.0.0.1:3001/api/auth/status

# guarded: 401 without a token
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/projects

# guarded with a token
TOKEN="$(curl -fsS -X POST http://127.0.0.1:3001/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"change-me-now"}' | jq -r .token)"
curl -fsS -H "Authorization: Bearer $TOKEN" http://127.0.0.1:3001/api/projects
```

The third command printing `401` and the fourth returning `{"success":true,…}` is the minimum
evidence that the auth mounts are actually in front of the API.

## Related pages

- [Auth and access](../admin/auth-and-access.md) — obtaining and refreshing the token.
- [Providers](./providers.md) — the capability rows `/api/providers` reports.
- [Diagnostics](../admin/diagnostics.md) — the diagnostics routes in detail.
- [Configuration](./configuration.md) — port, host, and API key.
