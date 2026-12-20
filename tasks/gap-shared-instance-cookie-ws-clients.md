---
id: gap-shared-instance-cookie-ws-clients
title: Shared-instance browser WebSockets must authenticate with the session
  cookie without a legacy JWT
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
---
## Proposal
The shared-instance login path authenticates through the HttpOnly `cp_shared_session` cookie and stores only its public identity plus CSRF token in sessionStorage; it does not mint the legacy localStorage `auth-token`. The production `/ws` server already resolves that cookie before upgrade, but the frontend still builds `/ws?token=...` only when a legacy JWT exists. On a fresh origin such as `dev-yaleh-72f1.cloudpit.dev`, this returns no URL and never creates the socket, so chat sends time out as “server not responding” while cookie-authenticated REST reads work. The same credential-selection mismatch exists in the browser shell and voice WebSocket URL paths. Keep separate from `gap-shared-instance-ws-gate-production-wiring` (done): that task wires server-side shared-instance WS authorization, not client-side socket startup for shared-instance identity.

## AC
- [x] A focused client regression test (`npx vitest run src/shared/tests/webSocketContext.test.tsx`) exits 0 and proves a shared-instance authenticated user with no localStorage JWT still constructs the chat `/ws` socket without a token query; cookie credentials remain same-origin/browser-managed, and no `No authentication token found` short-circuit occurs.
- [x] The same focused regression suite proves shared-instance `/shell` and `/voice-realtime` socket URL/connection paths do not require a legacy JWT, while single-user mode preserves its existing JWT URL behavior and missing-JWT refusal.
- [x] `npx tsc --noEmit -p tsconfig.json` exits 0, and `git diff --check` exits 0.
- [x] A real browser run against a shared-instance build with an authenticated cookie and empty `localStorage['auth-token']` opens the chat WS (101 upgrade), receives `chat_subscribed`, and a permitted test send receives its correlated `chat.send.accepted`; no false send-failed state is shown. The run also confirms the shell and voice URLs omit query-token credentials in shared-instance mode, without relaxing server authorization.

## DoD
A newly opened shared-instance origin can use chat, shell, and voice browser WebSockets using the existing HttpOnly cookie proof with no legacy JWT in localStorage. A real shared-instance browser session sends one permitted chat message through `/ws` and receives the server acceptance frame; single-user JWT behavior remains unchanged. No server-side authentication or authorization check is weakened.

## Evidence

Implementation commit `083936c09` on branch `task/gap-shared-instance-cookie-ws-clients`. The credential choice now lives in one shared leaf (`src/shared/websocketCredential.ts`): `hasSharedInstanceCookieSession()` reads the per-tab CSRF copy the shared-instance login stores, and `buildChatWebSocketUrl()` selects the same-origin cookie upgrade over a query JWT. `WebSocketContext` receives the server-probed mode as `cookieAuth` from `App` (the `useAuth().sharedInstance` port); the `/shell` and `/voice-realtime` builders read the same leaf because they are called outside React; the voice controller's missing-credential gate accepts a cookie session with no JWT. Single-user keeps its `?token=` query and missing-token refusal byte-for-byte.

### AC1 / AC2 — focused regression (repo-relative command)

`npx vitest run src/shared/tests/webSocketContext.test.tsx` → `Test Files 1 passed`, `Tests 7 passed`, exit 0. Arms:

- Shared instance, `token: null`, `cookieAuth: true`, empty `localStorage['auth-token']`: the chat socket URL is exactly `ws://<page-host>/ws` (no `?`, no `token=`), and no `No authentication token found` warning is emitted. The shared identity + CSRF are in sessionStorage; the cookie stays browser-managed.
- Shared instance shell: `getShellWebSocketUrl()` → `ws://<page-host>/shell`, no token query. Shared instance voice: `voiceRealtimeSocketUrl(null, 'session-1')` → `ws://<page-host>/voice-realtime?session=session-1`, no token query, and a stale `stale-jwt` argument is still omitted.
- Single-user controls: chat URL `.../ws?token=single-user-jwt`; chat with no token constructs **no** socket and warns `No authentication token found`; shell with a token keeps `?token=`, with none returns `null` and logs its own refusal; voice keeps `?token=…&session=…`.

Adjacent shipped tests re-run green: `voiceRealtimeController.test.ts`, `authToken.test.ts`, `authenticatedFetch.test.ts`, `sharedLayerIsolation.test.tsx`, `clientClockCannotExpireSession.test.tsx` → 41/41 pass.

### AC3 — typecheck and whitespace

`npx tsc --noEmit -p tsconfig.json` → exit 0. `git diff --check` → exit 0 (also `git diff --check develop...HEAD` → exit 0).

### AC4 — real isolated shared-instance browser run

Stack: own throwaway SQLite `auth.db` provisioned through the shipped `scripts/shared-instance/provision-accounts.mjs` (owner/writer/reader), own `HOME`, `CLOUDPIT_HOME`, `TMPDIR` and XDG roots under a temporary data dir, the worktree's own `server/index.ts` with `SHARED_INSTANCE=1` on a kernel-assigned private port, and one Vite client for the worktree on a second private port. Playwright Chromium signed in as Owner through the real shared-instance login form. The live `:3001`/`:3002` instance was not used.

Readings (private ports; raw JSON kept in the scratch data dir, not committed):

- After login: `localStorage['auth-token'] = null`; `sessionStorage['shared-instance-csrf']` and `['shared-instance-identity']` present; the only app cookie is `cp_shared_session` and it is `HttpOnly`.
- Chat socket: `ws://127.0.0.1:<vite-port>/ws` — no `token=` query. CDP `Network.webSocketHandshakeResponseReceived` for that URL → HTTP **101**. The `/?token=…` sockets in the same capture are Vite's HMR socket, not an app socket.
- The server answered `chat_subscribed` with `sendAck: "chat.send.accepted"`.
- One permitted send from the composer (a seeded session bound to a temporary project) produced `{"type":"chat.send", "deliveryId":"a54ddcfb-9964-45ab-a2ea-f83749a9777e", …}` and exactly the correlated `{"kind":"chat.send.accepted", "deliveryId":"a54ddcfb-9964-45ab-a2ea-f83749a9777e", "runId":"bdd4b89b-154b-4f2f-b28b-9c394d20b0af"}`. Acceptance latency 24 ms, well inside the shipped 5000 ms ack deadline. `document.body.innerText` never contained `Send failed` during the 6 s window or afterwards. (The synthetic seeded session has no real Claude transcript, so the model turn itself errors after acceptance; that is a true provider error, not the client's false send-failed state, and it is outside this client-transport criterion.)
- In the same page, importing the shipped modules and calling them gives `shell = ws://127.0.0.1:<vite-port>/shell`, `voice = ws://127.0.0.1:<vite-port>/voice-realtime?session=<id>`; neither carries `token=`, and a stale token argument is likewise omitted.
- Negative control (authorization not relaxed): a raw WebSocket upgrade to the server's `/ws` with no cookie → HTTP **401**.

### ADR-007 暗轴记录

- L_D architecture-ratchet: lineBudget=312980 pinned=312980 grandfathered=573
- L_G server-import-cycle-budget: files=1017 staticEdges=4162 dynamicEdges=10 sccs=0

## Touches
- tasks/gap-shared-instance-cookie-ws-clients.md
- src/App.tsx
- src/shared/context/WebSocketContext.tsx
- src/shared/websocketCredential.ts (new)
- src/modules/shell/utils/socket.ts
- src/shared/api/requests.ts
- src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeController.ts
- src/shared/tests/webSocketContext.test.tsx (new)
- scripts/suite-duration-baseline.tsv