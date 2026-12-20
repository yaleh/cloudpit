---
id: gap-shared-instance-ws-session-revalidation-and-reconnect
title: Recover shared-instance WebSockets after session lapse or transport loss
  without replaying sends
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

The cookie-authenticated WebSocket startup fix is now shipped: the current built service reports the deployed HEAD and the browser can open `/ws` without a legacy JWT. It does not yet make a long-lived page recover honestly after its shared cookie expires/is revoked, nor actively recover a transport that becomes half-open while the tab is backgrounded or the device changes networks. `WebSocketContext` still reconnects only after `onclose` with a fixed 3-second timer; browser WebSocket errors do not expose the handshake HTTP status. Shared-instance session discovery runs at mount, while the shared `/api/shared-instance/session` 401 response has no legacy `X-Auth-Error` signal consumed by the common request path. A tab can therefore remain visually signed in while its cookie-backed upgrades keep failing.

<!-- dedup-ref --> Related but distinct completed work: `gap-shared-instance-cookie-ws-clients` fixes initial credential selection (cookie, no JWT), `gap-shared-instance-ui-rest-access` classifies selected REST routes, and `gap-chat-send-accepted-ack-correlation` / `gap-activity-send-unreachable-draft-retry` own send acceptance and draft/retry semantics. This task owns connection/session recovery only. It must not replay a `chat.send` automatically: an acknowledgement timeout cannot prove the server did not accept the send.

## AC

- [ ] A shared-instance session probe that returns 401 makes the current page leave the authenticated UI and clear the per-tab shared identity/CSRF copy; an ordinary 403 authorization denial and transient network/5xx failure do not falsely log the user out. A focused client test names all three outcomes and exits 0.
- [ ] When an established shared-instance socket is closed or its announced application-heartbeat freshness expires, the client performs a bounded recovery attempt on `online`, `focus`, and transition to visible; after transport returns it opens at most one socket and re-subscribes the active session so the existing replay path catches up. `src/shared/tests/webSocketContext.test.tsx` (or an added focused test) proves no duplicate socket/timer after repeated signals and that recovery does not require a full page reload.
- [ ] A failed or ambiguous pending send is never automatically replayed during reconnect. With a draft pending, disconnect/reconnect leaves the draft available and emits zero second `chat.send` frames; the user can retry only through the existing composer action after the socket is usable. Existing correlated-ack and one-row retry tests stay green.
- [ ] A real isolated shared-instance browser run (cookie present, legacy JWT absent) covers both a live socket loss/recovery and a revoked/invalid shared session: successful revalidation restores one socket and subscription; invalid identity returns the page to the login state without manual reload. Record the session probe status, socket lifecycle, subscription, send-frame count, and build SHA.
- [ ] Focused auth/WebSocket tests, the isolated browser spec, `npm run typecheck`, and `git diff --check` exit 0; no production authorization is weakened and no credential value is logged.

## DoD

Operate a real cookie-authenticated shared-instance browser session through a transport interruption and through a server-side session revocation. The valid session recovers and resumes observation without page reload or duplicate socket; the revoked session visibly returns to sign-in; no message is replayed by reconnect. A real send made after recovery is accepted once through the existing correlated delivery protocol. Preserve the single-user JWT URL path and the existing rule that authorization 403 is not treated as an expired session.

## Touches

- tasks/gap-shared-instance-ws-session-revalidation-and-reconnect.md
- src/modules/auth/shared-instance/sharedInstanceSession.ts
- src/modules/auth/context/AuthContext.tsx
- src/shared/context/WebSocketContext.tsx
- src/shared/api/requests.ts
- src/shared/tests/webSocketContext.test.tsx
- src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx (new)
- e2e/shared-instance-ws-session-recovery.spec.ts (new)
- playwright.config.ts (only if the new spec needs a declared budget)