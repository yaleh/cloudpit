# Shared-instance entry audit

> Machine source: `docs/security/shared-instance-entry-inventory.json`
> Checker: `node scripts/shared-instance/entry-audit.mjs --check`

This audit enumerates every entry that can read or write a project, a session, a file, a
terminal, a port, a proxy, or start a process on behalf of a user. It exists before any
authorization change, because the shared-instance goal ("Readers may browse, Writers may
operate, Owners may administer; unclassified operations default to deny") cannot be proven
against a surface nobody has listed. Every row here is classified; there are no
`unclassified` rows today, and the next task consumes this table to add the default-deny
gate. Nothing in this directory changes runtime behaviour.

## Why the checker, not just the table

A hand-written table rots the moment a mount or a socket message is added. The checker
discovers the same entries from source and fails closed when the two disagree:

- REST: every literal `app.use(…)` / `app.get(…)` / `app.post(…)` in `server/` (constants and
  non-literal paths are the `discovery: manual` rows).
- WebSocket: every `pathname ===` / `pathname.startsWith` route and every inbound message
  `case` / `data.type` branch in the chat and shell services.
- MCP: every tool name registered under `server/modules/mcp-gateway/` (`name:` literals and
  `*_TOOL_NAME` constants).

`--json` prints the normalized inventory (`counts` plus sorted `entries`); the counts today are:

```
rest mounts: 51
websocket paths: 5
websocket message types: 18
MCP tools: 39
process entries (implicit launch + port forwarding): 5
total: 118
```

## Roles and Reader policy vocabulary

| Decision | Meaning for a Reader principal |
| --- | --- |
| `allow` | The surface is read-only for a Reader (or public static data). |
| `allow-read-only` | The mount mixes reads a Reader may use with writes; the next task must split the route instead of trusting the UI. Today the prefix is reachable by any authenticated principal. |
| `deny` | A Reader must be refused at the gate, even though today a logged-in Reader would be accepted by the shared JWT. |
| `n/a` | Middleware or authentication protocol: not a Reader-facing operation. |

A Writer keeps today's project operations. An Owner administers accounts, tokens,
credentials, plugins, the connector and the host. Today there is exactly one authenticated
identity: the JWT user. Every logged-in user is effectively an Owner, and the only per-action
ceiling is the MCP personal-access-token scope (`cloudcli:read`, session send/create/control,
approval, cockpit act). Nothing else distinguishes Reader from Writer.

## REST mounts

All literal mounts discovered in `server/`, plus the constant-path mounts that discovery cannot
see (`/mcp`, `/api/debug-agent`, static assets, the error handler, OAuth metadata). Protected
mounts share `authenticateToken`; a Reader verdict of `allow-read-only` means the prefix
currently offers reads and writes under the SAME JWT and must be split before a Reader can be
trusted with it.

| Entry | file:line | Auth today | Class | Reader | Writer/Owner | Side effects |
| --- | --- | --- | --- | --- | --- | --- |
| /api | `server/http-routes-wiring.ts:136` | none | middleware | n/a | service | apiNoStoreMiddleware: no-store/cache headers on every /api response |
| /api | `server/modules/auth/shared-instance-rest-wiring.ts:55` | shared session cookie or CLI/MCP token | middleware | n/a | service | mounts the shared-instance identity router and the REST authorization gate (opt-in; a single-user install mounts nothing) |
| /api/architecture | `server/http-routes-wiring.ts:246` | jwt | mixed | allow-read-only | writer | read session architecture graph; refresh recomputes the graph from transcripts |
| /api/assets | `server/http-routes-wiring.ts:159` | jwt | mixed | allow-read-only | writer | upload/serve chat images and files in the global ~/.cloudcli/assets store |
| /api/auth | `server/http-routes-wiring.ts:144` | none | middleware | n/a | service | secret-free auth request log line per request |
| /api/auth | `server/http-routes-wiring.ts:147` | mixed | write | n/a | owner | status/register/login public; user/refresh/logout authenticated; account creation and credential exchange |
| /api/browser-use | `server/http-routes-wiring.ts:239` | jwt | write | deny | writer | browser sessions/settings, runtime install, navigate/click/type |
| /api/browser-use-mcp | `server/http-routes-wiring.ts:236` | local-token | write | deny | owner | browser automation tool bridge; per-process bearer token, not a user principal |
| /api/cockpit/cards | `server/http-routes-wiring.ts:176` | jwt | mixed | allow-read-only | owner | open-card projection; the one confirmation write drives an action |
| /api/commands | `server/http-routes-wiring.ts:171` | jwt | read | allow | writer | reads slash-command definitions from project directories |
| /api/debug-agent | `server/modules/debug-agent/debug-agent.gate.ts:155` | jwt | write | deny | owner | arms debug scenarios, fakes the clock/queue, opens unattended turns; only mounted when DEBUG_AGENT is on |
| /api/discussions | `server/http-routes-wiring.ts:248` | jwt | mixed | allow-read-only | writer | read-only discussion listing and by-session read; creating one forks a provider session; end/continue/open/return write the discussion record |
| /api/diagnostics | `server/http-routes-wiring.ts:325` | jwt | read | deny | owner | diagnostics bundle and log-ring reads; content can include transcript text and local paths |
| /api/file-tree | `server/http-routes-wiring.ts:150` | jwt | mixed | allow-read-only | writer | browse project files and filesystem; create folder; write file; rename; delete |
| /api/git | `server/http-routes-wiring.ts:162` | jwt | mixed | allow-read-only | writer | read git status/log/diff; commit, branch, checkout (spawns git in project dirs) |
| /api/liaison | `server/http-routes-wiring.ts:347` | jwt | write | deny | writer | sends a message to a peer session through the fleet registry |
| /api/maintenance/projects | `server/http-routes-wiring.ts:156` | jwt | write | deny | owner | cleanup census; preview; hide/delete project jobs (destructive) |
| /api/notices | `server/http-routes-wiring.ts:225` | jwt | mixed | allow-read-only | writer | list "need to know" notices; revision-bound dismissal write |
| /api/notifications | `server/http-routes-wiring.ts:227` | jwt | mixed | allow-read-only | owner | push endpoint list/create/patch/delete; test push |
| /api/oauth | `server/http-routes-wiring.ts:189` | bearer-pat | read | allow | owner | personal-access-token self-check; answers the token own validity only |
| /api/oauth/authorize | `server/modules/oauth/oauth-server.mount.ts:207` | jwt | write | deny | owner | consent JSON API: grants scopes to an OAuth client for the caller |
| /api/oauth/clients | `server/http-routes-wiring.ts:200` | jwt | write | deny | owner | mints a confidential OAuth client; plaintext secret shown once |
| /api/observation | `server/modules/observation/index.ts:212` | jwt | mixed | allow-read-only | service | observation event stream read; publish seam is internal |
| /api/plugins | `server/http-routes-wiring.ts:233` | jwt | write | deny | owner | install/enable/start/stop plugin servers; HTTP proxy to a plugin localhost port (spawns processes) |
| /api/projects | `server/http-routes-wiring.ts:153` | jwt | mixed | allow-read-only | writer | project list/create/rename/delete, clone from git, session listing and deletion |
| /api/providers | `server/modules/providers/index.ts:457` | jwt | mixed | allow-read-only | writer | session list/detail/history reads; create/start/interrupt/delete launch provider processes |
| /api/quay | `server/modules/quay/index.ts:189` | jwt | mixed | allow-read-only | writer | quay snapshot/tasks/goals; spawns the quay CLI read-only and loads status indexes |
| /api/remote-access | `server/http-routes-wiring.ts:350` | jwt | mixed | deny | owner | cloud connector connect/poll/disconnect and config/token writes (outbound tunnel) |
| /api/reply-suggestions | `server/http-routes-wiring.ts:279` | jwt | mixed | allow-read-only | writer | reads the last assistant turn for rewrite chips; settings/diagnostics writes |
| /api/scheduled-messages | `server/http-routes-wiring.ts:348` | jwt | write | deny | writer | schedule/list/delete future sends; the dispatcher later sends without a live caller |
| /api/session-hosts | `server/modules/session-hosts/index.ts:182` | jwt | mixed | allow-read-only | writer | host listing/read; start/close a resident host (spawns a provider process) |
| /api/sessions | `server/http-routes-wiring.ts:355` | jwt | read | allow | service | activity snapshot per session (identifiers/state, no transcript text) |
| /api/settings | `server/http-routes-wiring.ts:208` | jwt | write | deny | owner | OAuth grants list/revoke; OAuth clients list/disable |
| /api/settings/features | `server/modules/settings/index.ts:113` | jwt | read | allow | service | feature flag reading |
| /api/settings | `server/modules/settings/index.ts:118` | jwt | write | deny | owner | credentials, access tokens, provider endpoints, MCP audit, cockpit session-start settings |
| /api/system | `server/http-routes-wiring.ts:220` | jwt | read | allow | service | system/version metadata |
| /api/taskmaster | `server/http-routes-wiring.ts:168` | jwt | write | deny | writer | spawns the task-master CLI; reads/writes task files in the project |
| /api/user | `server/http-routes-wiring.ts:230` | jwt | mixed | allow-read-only | writer | preferences, drafts, git-config and onboarding writes scoped to the caller |
| /api/voice | `server/http-routes-wiring.ts:357` | jwt | mixed | allow-read-only | writer | voice listing; text-to-speech generation against an upstream model |
| /api/voice-realtime | `server/http-routes-wiring.ts:373` | jwt | write | deny | writer | audio-in diagnosis and live round trips to the upstream model; journal/capture clears; speaker-model download |
| /api/worktrees | `server/http-routes-wiring.ts:165` | jwt | write | deny | writer | create/remove git worktrees on the filesystem |
| /api | `server/http-routes-wiring.ts:139` | apikey-optional | middleware | n/a | service | optional API-key validation when configured |
| /health | `server/http-routes-wiring.ts:117` | none | read | allow | service | public health/version/buildSha |
| /mcp | `server/modules/mcp-gateway/mcp-gateway.transport.ts:346` | loopback+bearer-pat | mixed | allow-read-only | writer | the MCP gateway: 39 tools including session writes; loopback guard + bearer PAT + per-tool scopes |
| /oauth | `server/modules/oauth/oauth-server.mount.ts:202` | client-credentials | mixed | n/a | service | OAuth authorization-server endpoints: authorize document, token, revoke, jwks |
| /oauth, /api/oauth/authorize, /mcp, /.well-known/oauth-authorization-server, /.well-known/oauth-protected-resource | `server/mcp-gateway-oauth-wiring.ts:258` | none | middleware | n/a | service | secret-free request log for OAuth/MCP surfaces; redacts state/code/challenge |
| /oauth/register | `server/modules/oauth/oauth-clients.routes.ts:54` | none | write | deny | service | public dynamic client registration under an allowlist + scheme policy |
| /voice-client | `server/http-routes-wiring.ts:406` | none | static | allow | service | public recogniser runtime/model assets; name whitelist |
| error-middleware | `server/mcp-gateway-oauth-wiring.ts:565` | none | middleware | n/a | service | translates thrown errors to responses (4-argument error handler) |
| /.well-known/oauth-* | `server/modules/mcp-gateway/oauth-metadata.mount.ts:57` | none | read | allow | service | serves the .well-known OAuth authorization-server/resource metadata |
| static-assets | `server/mcp-gateway-oauth-wiring.ts:554` | none | static | allow | service | serves dist/public and the SPA catch-all for non-API paths |

### Password change and reset subroutes (PW-05)

These are subroutes of mounts already enumerated above (`/api/shared-instance` and `/api/auth`),
so they add no mount row; they are listed here because they are identity/credential writes with a
Reader-facing decision. All three verify a current password or an Owner capability; none of them
is a UI-gated action.

| Entry | file:line | Auth today | Class | Reader | Writer/Owner | Side effects |
| --- | --- | --- | --- | --- | --- | --- |
| POST /api/shared-instance/password | `server/modules/auth/auth.routes.ts:187` | shared session cookie or CLI/MCP token + `x-csrf-token` | write | allow (self only; must prove the current password) | owner | verifies the current password, writes the scrypt hash + `session_version` in one row, re-signs the acting browser's cookie/CSRF; other sessions answer `401` on their next request/frame |
| POST /api/shared-instance/accounts/:userId/password | `server/modules/auth/auth.routes.ts:199` | shared session cookie or CLI/MCP token + `x-csrf-token`; Owner capability `account.manage` (`accounts.reset-password`) | write | deny (`403` before the handler) | owner | atomic hash + `session_version` write; `password-changed` revocation fan-out closes the target's live sockets (`4001`); target must log in again; Owner self-reset is `400` |
| POST /api/auth/password | `server/modules/auth/auth.routes.ts:92` | single-user JWT (`authenticateToken`) | write | n/a (single-user has one account; route is not mounted while `SHARED_INSTANCE` is on) | owner (the local account) | verifies the current password and returns a replacement JWT; wrong current password `400`, no token |

Shared-mode self-change answers `400 SHARED_INSTANCE_PASSWORD_CURRENT_INVALID` for a wrong current
password and reserves `401` for a missing/invalid session; the route-level evidence is the real
three-browser criterion (`e2e/shared-instance-multi-browser.spec.ts`).

## WebSocket surfaces

### Paths

| Entry | file:line | Auth today | Class | Reader | Writer/Owner | Side effects |
| --- | --- | --- | --- | --- | --- | --- |
| /desktop-notifications | `server/modules/websocket/services/transport/websocket-server.service.ts:122` | jwt | read | allow | service | server-to-client push notifications; no inbound project writes |
| /plugin-ws/ | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | jwt | write | deny | owner | raw WebSocket proxy to a plugin localhost port |
| /shell | `server/modules/websocket/services/transport/websocket-server.service.ts:112` | jwt | write | deny | owner | interactive pty terminal; arbitrary commands in the server environment |
| /voice-realtime | `server/modules/websocket/services/transport/websocket-server.service.ts:132` | jwt | write | deny | writer | live voice audio to the upstream model; spend |
| /ws | `server/modules/websocket/services/transport/websocket-server.service.ts:117` | jwt | mixed | allow-read-only | writer | chat gateway: streaming provider output, 15 inbound message types |

### Inbound message types

The chat gateway (`/ws`) and the pty (`/shell`) share one handshake verifier. The `auth`
column is the handshake, not a per-message check: any authenticated socket may send any message
of its transport.

| Entry | file:line | Auth today | Class | Reader | Writer/Owner | Side effects |
| --- | --- | --- | --- | --- | --- | --- |
| activity.subscribe | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1428` | jwt | read | allow | writer | subscribes to activity frames |
| chat.abort | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1413` | jwt | write | deny | writer | aborts the current run |
| chat.background-task | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1422` | jwt | write | deny | writer | hands a turn to a background task |
| chat.cancel-queued | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1416` | jwt | write | deny | writer | withdraws a queued message |
| chat.edit-send | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1407` | jwt | write | deny | writer | edits the previous user turn and starts a provider run |
| chat.permission-response | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1449` | jwt | write | deny | writer | answers a pending approval (allows tool execution) |
| chat.send | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1410` | jwt | write | deny | writer | sends a user turn; starts/resumes a provider session (implicit launch) |
| chat.stop-task | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1419` | jwt | write | deny | writer | stops a background task |
| chat.subscribe | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1425` | jwt | read | allow | writer | subscribes to a session output stream |
| cockpit.event | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1446` | jwt | write | deny | writer | drives cockpit card state, including confirmed sends |
| cockpit.hello | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1443` | jwt | write | allow | writer | registers a cockpit participant |
| init | `server/modules/websocket/services/ui/shell-websocket.service.ts:304` | jwt | write | deny | writer | opens the pty and starts a shell |
| input | `server/modules/websocket/services/ui/shell-websocket.service.ts:551` | jwt | write | deny | writer | writes arbitrary input to the pty |
| resize | `server/modules/websocket/services/ui/shell-websocket.service.ts:558` | jwt | write | deny | writer | controls the pty geometry |
| ui.hello | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1431` | jwt | write | allow | writer | registers this browser tab identity |
| ui.navigate_ack | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1437` | jwt | read | allow | writer | acknowledges a navigation instruction |
| ui.navigate_result | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1440` | jwt | read | allow | writer | reports a navigation outcome |
| ui.state_response | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1434` | jwt | read | allow | writer | answers a visible-context request |

## MCP tools

The MCP gateway is reachable only when `MCP_ENABLED` opens, behind a loopback guard and a
bearer personal-access token. The per-tool `requiredScope` is the only authorization that
exists today; the Reader column assumes a token carrying `cloudcli:read` and no write scopes.
Conditional registrations are still listed: the audit must see the tool even when a given boot
does not wire its deps.

| Entry | file:line | Auth today | Class | Reader | Writer/Owner | Side effects |
| --- | --- | --- | --- | --- | --- | --- |
| approval_answer | `server/modules/mcp-gateway/tools/approvals/mcp-approvals.ts:480` | bearer-pat+scope | write | deny | writer | answers a pending approval (allows tool execution) |
| approvals_list | `server/modules/mcp-gateway/tools/approvals/mcp-approvals.ts:443` | bearer-pat+scope | read | allow | writer | pending approval listing |
| changes | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:208` | bearer-pat+scope | read | allow | writer | incremental change stream |
| cockpit_card | `server/modules/mcp-gateway/tools/cockpit/mcp-cockpit-tools.ts:250` | bearer-pat+scope | read | allow | writer | one cockpit card read |
| cockpit_card_brief | `server/modules/mcp-gateway/tools/cockpit/mcp-cockpit-tools.ts:257` | bearer-pat+scope | read | allow | writer | cockpit card brief read |
| cockpit_card_confirm | `server/modules/mcp-gateway/tools/cockpit/mcp-cockpit-tools.ts:265` | bearer-pat+scope | write | deny | writer | confirmed cockpit send/action |
| cockpit_cards | `server/modules/mcp-gateway/tools/cockpit/mcp-cockpit-tools.ts:242` | bearer-pat+scope | read | allow | writer | cockpit card listing |
| draft_get | `server/modules/mcp-gateway/tools/sessions/mcp-draft.ts:67` | bearer-pat+scope | read | allow | writer | unsent composer text read |
| draft_set | `server/modules/mcp-gateway/tools/sessions/mcp-draft.ts:68` | bearer-pat+scope | write | deny | writer | writes the caller unsent composer text |
| draft_submit | `server/modules/mcp-gateway/tools/sessions/mcp-draft.ts:69` | bearer-pat+scope | write | deny | writer | submits composer text as a turn |
| engineering_case_search | `server/modules/mcp-gateway/tools/read/mcp-engineering-case-search.ts:42` | bearer-pat+scope | read | allow | writer | engineering case index search (verified solutions, failed experiments and decisions); read-only by construction |
| knowledge_facts | `server/modules/mcp-gateway/tools/read/mcp-knowledge-facts.ts:44` | bearer-pat+scope | read | allow | writer | knowledge fact source read |
| mcp_usage_stats | `server/modules/mcp-gateway/tools/read/mcp-usage-stats.ts:68` | bearer-pat+scope | read | allow | writer | MCP audit aggregation |
| overview | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:120` | bearer-pat+scope | read | allow | writer | project overview reading |
| project_create | `server/modules/mcp-gateway/mcp-project-create.ts:72` | bearer-pat+scope | write | deny | writer | creates a project |
| projects_list | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:125` | bearer-pat+scope | read | allow | writer | project listing |
| quay_snapshot | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:152` | bearer-pat+scope | read | allow | writer | quay snapshot refresh (may spawn quay CLI read-only) |
| run_get | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:146` | bearer-pat+scope | read | allow | writer | run read |
| session_background | `server/modules/mcp-gateway/tools/sessions/mcp-session-background.ts:351` | bearer-pat+scope | write | deny | writer | moves a turn to a background task |
| session_cancel_queued | `server/modules/mcp-gateway/mcp-gateway.resident-tools.ts:72` | bearer-pat+scope | write | deny | writer | withdraws a queued send |
| session_close | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:176` | bearer-pat+scope | write | deny | writer | closes a session |
| session_create | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:161` | bearer-pat+scope | write | deny | writer | creates a session (implicit launch) |
| session_get | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:136` | bearer-pat+scope | read | allow | writer | one session metadata/host/run |
| session_interrupt | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:166` | bearer-pat+scope | write | deny | writer | interrupts a run |
| session_read | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:141` | bearer-pat+scope | read | allow | writer | transcript read |
| session_reconfigure | `server/modules/mcp-gateway/tools/sessions/mcp-session-reconfigure.ts:318` | bearer-pat+scope | write | deny | writer | changes model/effort for a session |
| session_search | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:175` | bearer-pat+scope | read | allow | writer | full-text transcript search |
| session_send | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:156` | bearer-pat+scope | write | deny | writer | sends a turn to a session (implicit launch) |
| session_start | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:171` | bearer-pat+scope | write | deny | writer | starts a session (implicit launch) |
| session_steer | `server/modules/mcp-gateway/tools/sessions/mcp-session-steer.ts:58` | bearer-pat+scope | write | deny | writer | steers a running turn |
| sessions_list | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:130` | bearer-pat+scope | read | allow | writer | session listing |
| ui_clients_list | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:169` | bearer-pat+scope | read | allow | writer | connected-device listing |
| ui_focus_turn | `server/modules/mcp-gateway/tools/ui/mcp-ui-focus-turn.ts:130` | bearer-pat+scope | write | deny | writer | drives a browser focus |
| ui_last_opened_session | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:157` | bearer-pat+scope | read | allow | writer | browser last-opened read |
| ui_open_session | `server/modules/mcp-gateway/tools/ui/mcp-ui-navigation-tools.ts:58` | bearer-pat+scope | write | deny | writer | drives a browser to open a session |
| ui_open_task | `server/modules/mcp-gateway/tools/ui/mcp-ui-navigation-tools.ts:77` | bearer-pat+scope | write | deny | writer | drives a browser to open a task |
| ui_selected_text | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:181` | bearer-pat+scope | read | allow | writer | user selected text (extra scope) |
| ui_show_diff | `server/modules/mcp-gateway/tools/ui/mcp-ui-navigation-tools.ts:71` | bearer-pat+scope | write | deny | writer | drives a browser diff view |
| ui_visible_context | `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:163` | bearer-pat+scope | read | allow | writer | browser visible-context read |

## Cross-cutting entry classes

The same entry can be a REST mount and a proxy, or a socket and a terminal. These views group
the inventory by the categories the shared-instance goal names explicitly.

### File access (9)

| Entry | Transport | file:line | Auth today | Class | Reader | Why it is in this class |
| --- | --- | --- | --- | --- | --- | --- |
| /api/assets | rest | `server/http-routes-wiring.ts:159` | jwt | mixed | allow-read-only | upload/serve chat images and files in the global ~/.cloudcli/assets store |
| /api/commands | rest | `server/http-routes-wiring.ts:171` | jwt | read | allow | reads slash-command definitions from project directories |
| /api/file-tree | rest | `server/http-routes-wiring.ts:150` | jwt | mixed | allow-read-only | browse project files and filesystem; create folder; write file; rename; delete |
| /api/maintenance/projects | rest | `server/http-routes-wiring.ts:156` | jwt | write | deny | cleanup census; preview; hide/delete project jobs (destructive) |
| /api/projects | rest | `server/http-routes-wiring.ts:153` | jwt | mixed | allow-read-only | project list/create/rename/delete, clone from git, session listing and deletion |
| /api/voice-realtime | rest | `server/http-routes-wiring.ts:373` | jwt | write | deny | audio-in diagnosis and live round trips to the upstream model; journal/capture clears; speaker-model download |
| /api/worktrees | rest | `server/http-routes-wiring.ts:165` | jwt | write | deny | create/remove git worktrees on the filesystem |
| /voice-client | rest | `server/http-routes-wiring.ts:406` | none | static | allow | public recogniser runtime/model assets; name whitelist |
| static-assets | rest | `server/mcp-gateway-oauth-wiring.ts:554` | none | static | allow | serves dist/public and the SPA catch-all for non-API paths |

### Terminal (1)

| Entry | Transport | file:line | Auth today | Class | Reader | Why it is in this class |
| --- | --- | --- | --- | --- | --- | --- |
| /shell | ws | `server/modules/websocket/services/transport/websocket-server.service.ts:112` | jwt | write | deny | interactive pty terminal; arbitrary commands in the server environment |

### Proxy and outbound tunnels (12)

| Entry | Transport | file:line | Auth today | Class | Reader | Why it is in this class |
| --- | --- | --- | --- | --- | --- | --- |
| plugin HTTP port-forward | process | `server/modules/plugins/plugins.routes.ts:49` | jwt | write | deny | proxies HTTP requests to a plugin localhost port |
| plugin websocket port-forward | process | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | jwt | write | deny | forwards a raw socket to a plugin server port read from the plugin registry |
| /api/browser-use | rest | `server/http-routes-wiring.ts:239` | jwt | write | deny | browser sessions/settings, runtime install, navigate/click/type |
| /api/browser-use-mcp | rest | `server/http-routes-wiring.ts:236` | local-token | write | deny | browser automation tool bridge; per-process bearer token, not a user principal |
| /api/debug-agent | rest | `server/modules/debug-agent/debug-agent.gate.ts:155` | jwt | write | deny | arms debug scenarios, fakes the clock/queue, opens unattended turns; only mounted when DEBUG_AGENT is on |
| /api/plugins | rest | `server/http-routes-wiring.ts:233` | jwt | write | deny | install/enable/start/stop plugin servers; HTTP proxy to a plugin localhost port (spawns processes) |
| /api/remote-access | rest | `server/http-routes-wiring.ts:350` | jwt | mixed | deny | cloud connector connect/poll/disconnect and config/token writes (outbound tunnel) |
| /api/voice | rest | `server/http-routes-wiring.ts:357` | jwt | mixed | allow-read-only | voice listing; text-to-speech generation against an upstream model |
| /api/voice-realtime | rest | `server/http-routes-wiring.ts:373` | jwt | write | deny | audio-in diagnosis and live round trips to the upstream model; journal/capture clears; speaker-model download |
| /mcp | rest | `server/modules/mcp-gateway/mcp-gateway.transport.ts:346` | loopback+bearer-pat | mixed | allow-read-only | the MCP gateway: 39 tools including session writes; loopback guard + bearer PAT + per-tool scopes |
| /plugin-ws/ | ws | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | jwt | write | deny | raw WebSocket proxy to a plugin localhost port |
| /voice-realtime | ws | `server/modules/websocket/services/transport/websocket-server.service.ts:132` | jwt | write | deny | live voice audio to the upstream model; spend |

### Port forwarding (3)

| Entry | Transport | file:line | Auth today | Class | Reader | Why it is in this class |
| --- | --- | --- | --- | --- | --- | --- |
| plugin HTTP port-forward | process | `server/modules/plugins/plugins.routes.ts:49` | jwt | write | deny | proxies HTTP requests to a plugin localhost port |
| plugin websocket port-forward | process | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | jwt | write | deny | forwards a raw socket to a plugin server port read from the plugin registry |
| /plugin-ws/ | ws | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | jwt | write | deny | raw WebSocket proxy to a plugin localhost port |

### Implicit launch (20)

| Entry | Transport | file:line | Auth today | Class | Reader | Why it is in this class |
| --- | --- | --- | --- | --- | --- | --- |
| chat.send -> provider run | process | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:465` | jwt | write | deny | a chat.send with no live run starts/resumes the provider host for that session |
| scheduled dispatcher | process | `server/modules/scheduled-messages/services/scheduled-message-dispatcher.service.ts:187` | service-timer | write | deny | a timer sends due messages and drains per-session queues without a live caller |
| resident unattended turn | process | `server/main.ts:354` | service | write | deny | a resident process opens a turn (and a run) on its own when a background task finishes |
| session_create | mcp | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:161` | bearer-pat+scope | write | deny | creates a session (implicit launch) |
| session_send | mcp | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:156` | bearer-pat+scope | write | deny | sends a turn to a session (implicit launch) |
| session_start | mcp | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:171` | bearer-pat+scope | write | deny | starts a session (implicit launch) |
| /api/browser-use | rest | `server/http-routes-wiring.ts:239` | jwt | write | deny | browser sessions/settings, runtime install, navigate/click/type |
| /api/debug-agent | rest | `server/modules/debug-agent/debug-agent.gate.ts:155` | jwt | write | deny | arms debug scenarios, fakes the clock/queue, opens unattended turns; only mounted when DEBUG_AGENT is on |
| /api/git | rest | `server/http-routes-wiring.ts:162` | jwt | mixed | allow-read-only | read git status/log/diff; commit, branch, checkout (spawns git in project dirs) |
| /api/liaison | rest | `server/http-routes-wiring.ts:347` | jwt | write | deny | sends a message to a peer session through the fleet registry |
| /api/plugins | rest | `server/http-routes-wiring.ts:233` | jwt | write | deny | install/enable/start/stop plugin servers; HTTP proxy to a plugin localhost port (spawns processes) |
| /api/providers | rest | `server/modules/providers/index.ts:457` | jwt | mixed | allow-read-only | session list/detail/history reads; create/start/interrupt/delete launch provider processes |
| /api/quay | rest | `server/modules/quay/index.ts:189` | jwt | mixed | allow-read-only | quay snapshot/tasks/goals; spawns the quay CLI read-only and loads status indexes |
| /api/remote-access | rest | `server/http-routes-wiring.ts:350` | jwt | mixed | deny | cloud connector connect/poll/disconnect and config/token writes (outbound tunnel) |
| /api/scheduled-messages | rest | `server/http-routes-wiring.ts:348` | jwt | write | deny | schedule/list/delete future sends; the dispatcher later sends without a live caller |
| /api/session-hosts | rest | `server/modules/session-hosts/index.ts:182` | jwt | mixed | allow-read-only | host listing/read; start/close a resident host (spawns a provider process) |
| /api/taskmaster | rest | `server/http-routes-wiring.ts:168` | jwt | write | deny | spawns the task-master CLI; reads/writes task files in the project |
| /api/voice-realtime | rest | `server/http-routes-wiring.ts:373` | jwt | write | deny | audio-in diagnosis and live round trips to the upstream model; journal/capture clears; speaker-model download |
| /api/worktrees | rest | `server/http-routes-wiring.ts:165` | jwt | write | deny | create/remove git worktrees on the filesystem |
| chat.send | ws | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1410` | jwt | write | deny | sends a user turn; starts/resumes a provider session (implicit launch) |

## Entries that are unauthenticated or protected only by a non-user token

These are the rows where "the UI did not show it" is farthest from authorization. The
shared-instance goal requires each to either gain a Principal boundary or be documented as a
deliberate public surface.

| Entry | file:line | Protection today | Reader decision | Note |
| --- | --- | --- | --- | --- |
| /api/auth | `server/http-routes-wiring.ts:144` | no user principal for register/login | n/a | account creation and credential exchange are public |
| /oauth/register | `server/modules/oauth/oauth-clients.routes.ts:54` | no user principal; allowlist + scheme policy | deny | any caller can register a client when DCR is on |
| /oauth | `server/modules/oauth/oauth-server.mount.ts:202` | OAuth client credentials only | n/a | token/revoke/jwks are public protocol endpoints |
| /health | `server/http-routes-wiring.ts:117` | none | allow | version and build sha are public |
| /voice-client | `server/http-routes-wiring.ts:406` | none | allow | public recogniser assets; name whitelist |
| /api/browser-use-mcp | `server/http-routes-wiring.ts:236` | per-process bearer token, not a user principal | deny | full browser control is reachable with a token that carries no user identity |
| static-assets | `server/mcp-gateway-oauth-wiring.ts:554` | none | allow | SPA shell only; API routes are mounted before it |
| plugin websocket port-forward | `server/modules/websocket/services/transport/websocket-server.service.ts:127` | JWT handshake, then raw proxy | deny | any authenticated socket can reach a plugin port |
| plugin HTTP port-forward | `server/modules/plugins/plugins.routes.ts:49` | JWT | deny | any authenticated caller can proxy to a plugin port |

## Writes the UI hides but the API accepts

These writes live under prefixes whose read half a Reader legitimately uses. Hiding the
control in the frontend is not a decision: the mounted router accepts the verb with the same
JWT that reads the page. This is the concrete work item for the default-deny task.

| Prefix | Representative write route | file:line | Reader today |
| --- | --- | --- | --- |
| /api/file-tree | POST /create-folder | `server/modules/file-tree/file-tree.routes.ts:122` | allow-read-only |
| /api/file-tree | PUT /projects/:projectId/file | `server/modules/file-tree/file-tree.routes.ts:146` | allow-read-only |
| /api/file-tree | POST /projects/:projectId/files/create | `server/modules/file-tree/file-tree.routes.ts:182` | allow-read-only |
| /api/file-tree | PUT /projects/:projectId/files/rename | `server/modules/file-tree/file-tree.routes.ts:201` | allow-read-only |
| /api/file-tree | DELETE /projects/:projectId/files | `server/modules/file-tree/file-tree.routes.ts:216` | allow-read-only |
| /api/git | POST /commit | `server/modules/git/git.routes.ts:618` | allow-read-only |
| /api/git | POST /checkout | `server/modules/git/git.routes.ts:798` | allow-read-only |
| /api/settings | POST /credentials | `server/modules/settings/settings.routes.ts:113` | deny |
| /api/settings | POST /access-tokens | `server/modules/settings/settings.routes.ts:142` | deny |
| /api/providers | POST/PATCH/DELETE session routes | `server/modules/providers/provider.routes.ts:681` | allow-read-only |
| /api/plugins | POST /install | `server/modules/plugins/plugins.routes.ts:37` | deny |
| /api/projects | PUT/POST/DELETE project routes | `server/modules/projects/projects.routes.ts:123` | allow-read-only |
| /api/user | PUT /drafts | `server/modules/user/user.routes.ts:75` | allow-read-only |
| /api/notices | POST dismissal | `server/modules/notices/notices.routes.ts:67` | allow-read-only |
| /api/cockpit/cards | POST card confirmation | `server/http-routes-wiring.ts:176` | allow-read-only |

## Implicit launch and background writers

A request is not the only writer. These paths start work without a live caller, so a
capability check placed only on the inbound HTTP/WS handler would miss them.

| Entry | file:line | Trigger | Side effects |
| --- | --- | --- | --- |
| chat.send -> provider run | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:465` | jwt | a chat.send with no live run starts/resumes the provider host for that session |
| scheduled dispatcher | `server/modules/scheduled-messages/services/scheduled-message-dispatcher.service.ts:187` | service-timer | a timer sends due messages and drains per-session queues without a live caller |
| resident unattended turn | `server/main.ts:354` | service | a resident process opens a turn (and a run) on its own when a background task finishes |
| session_create | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:161` | bearer-pat+scope | creates a session (implicit launch) |
| session_send | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:156` | bearer-pat+scope | sends a turn to a session (implicit launch) |
| session_start | `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:171` | bearer-pat+scope | starts a session (implicit launch) |
| /api/browser-use | `server/http-routes-wiring.ts:239` | jwt | browser sessions/settings, runtime install, navigate/click/type |
| /api/debug-agent | `server/modules/debug-agent/debug-agent.gate.ts:155` | jwt | arms debug scenarios, fakes the clock/queue, opens unattended turns; only mounted when DEBUG_AGENT is on |
| /api/git | `server/http-routes-wiring.ts:162` | jwt | read git status/log/diff; commit, branch, checkout (spawns git in project dirs) |
| /api/liaison | `server/http-routes-wiring.ts:347` | jwt | sends a message to a peer session through the fleet registry |
| /api/plugins | `server/http-routes-wiring.ts:233` | jwt | install/enable/start/stop plugin servers; HTTP proxy to a plugin localhost port (spawns processes) |
| /api/providers | `server/modules/providers/index.ts:457` | jwt | session list/detail/history reads; create/start/interrupt/delete launch provider processes |
| /api/quay | `server/modules/quay/index.ts:189` | jwt | quay snapshot/tasks/goals; spawns the quay CLI read-only and loads status indexes |
| /api/remote-access | `server/http-routes-wiring.ts:350` | jwt | cloud connector connect/poll/disconnect and config/token writes (outbound tunnel) |
| /api/scheduled-messages | `server/http-routes-wiring.ts:348` | jwt | schedule/list/delete future sends; the dispatcher later sends without a live caller |
| /api/session-hosts | `server/modules/session-hosts/index.ts:182` | jwt | host listing/read; start/close a resident host (spawns a provider process) |
| /api/taskmaster | `server/http-routes-wiring.ts:168` | jwt | spawns the task-master CLI; reads/writes task files in the project |
| /api/voice-realtime | `server/http-routes-wiring.ts:373` | jwt | audio-in diagnosis and live round trips to the upstream model; journal/capture clears; speaker-model download |
| /api/worktrees | `server/http-routes-wiring.ts:165` | jwt | create/remove git worktrees on the filesystem |
| chat.send | `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1410` | jwt | sends a user turn; starts/resumes a provider session (implicit launch) |

## Classification status

Every discovered entry has a row. `--check` proves three things: the inventory is non-empty,
ids are unique, and the source still declares exactly the entries the inventory names (and
vice versa). The checker also verifies that every row's `file` still contains its `anchor`;
line numbers are recorded for review and can be re-pinned with `--strict-lines`.

What remains for the next task (`未分类默认拒绝`):

1. Introduce the Principal/Capability/Authorization gate and route every entry through it.
2. Split `allow-read-only` prefixes into per-route capabilities; do not accept the frontend
   as the boundary.
3. Give the local-token and OAuth protocol entries an explicit public/owner classification
   rather than inheriting "no principal means allowed".
4. Re-run `entry-audit.mjs --check` after the gate lands: a new mount that bypasses it must
   fail the checker, which is the point of committing the inventory now.

## Maintenance

Add a row in the same change that adds a mount, a socket message or an MCP tool. The checker
will name an unregistered entry by `file:line` and path, so the omission is mechanical rather
than a review habit. The shipped counts are the baseline the next task starts from:
51 REST mounts, 5 WebSocket paths, 18 inbound WebSocket message types, 39 MCP tools and 5
process entries.

