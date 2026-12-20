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
- [ ] A focused client regression test (`npx vitest run src/shared/tests/webSocketContext.test.tsx`) exits 0 and proves a shared-instance authenticated user with no localStorage JWT still constructs the chat `/ws` socket without a token query; cookie credentials remain same-origin/browser-managed, and no `No authentication token found` short-circuit occurs.
- [ ] The same focused regression suite proves shared-instance `/shell` and `/voice-realtime` socket URL/connection paths do not require a legacy JWT, while single-user mode preserves its existing JWT URL behavior and missing-JWT refusal.
- [ ] `npx tsc --noEmit -p tsconfig.json` exits 0, and `git diff --check` exits 0.
- [ ] A real browser run against a shared-instance build with an authenticated cookie and empty `localStorage['auth-token']` opens the chat WS (101 upgrade), receives `chat_subscribed`, and a permitted test send receives its correlated `chat.send.accepted`; no false send-failed state is shown. The run also confirms the shell and voice URLs omit query-token credentials in shared-instance mode, without relaxing server authorization.

## DoD
A newly opened shared-instance origin can use chat, shell, and voice browser WebSockets using the existing HttpOnly cookie proof with no legacy JWT in localStorage. A real shared-instance browser session sends one permitted chat message through `/ws` and receives the server acceptance frame; single-user JWT behavior remains unchanged. No server-side authentication or authorization check is weakened.

## Touches
- tasks/gap-shared-instance-cookie-ws-clients.md
- src/App.tsx
- src/shared/context/WebSocketContext.tsx
- src/modules/shell/utils/socket.ts
- src/shared/api/requests.ts
- src/shared/tests/webSocketContext.test.tsx (new)
- scripts/suite-duration-baseline.tsv