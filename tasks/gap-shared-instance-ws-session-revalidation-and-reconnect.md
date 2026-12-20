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

- [x] A shared-instance session probe that returns 401 makes the current page leave the authenticated UI and clear the per-tab shared identity/CSRF copy; an ordinary 403 authorization denial and transient network/5xx failure do not falsely log the user out. A focused client test names all three outcomes and exits 0.
- [x] When an established shared-instance socket is closed or its announced application-heartbeat freshness expires, the client performs a bounded recovery attempt on `online`, `focus`, and transition to visible; after transport returns it opens at most one socket and re-subscribes the active session so the existing replay path catches up. `src/shared/tests/webSocketContext.test.tsx` (or an added focused test) proves no duplicate socket/timer after repeated signals and that recovery does not require a full page reload.
- [x] A failed or ambiguous pending send is never automatically replayed during reconnect. With a draft pending, disconnect/reconnect leaves the draft available and emits zero second `chat.send` frames; the user can retry only through the existing composer action after the socket is usable. Existing correlated-ack and one-row retry tests stay green.
- [x] A real isolated shared-instance browser run (cookie present, legacy JWT absent) covers both a live socket loss/recovery and a revoked/invalid shared session: successful revalidation restores one socket and subscription; invalid identity returns the page to the login state without manual reload. Record the session probe status, socket lifecycle, subscription, send-frame count, and build SHA.
- [x] Focused auth/WebSocket tests, the isolated browser spec, `npm run typecheck`, and `git diff --check` exit 0; no production authorization is weakened and no credential value is logged.

## DoD

Operate a real cookie-authenticated shared-instance browser session through a transport interruption and through a server-side session revocation. The valid session recovers and resumes observation without page reload or duplicate socket; the revoked session visibly returns to sign-in; no message is replayed by reconnect. A real send made after recovery is accepted once through the existing correlated delivery protocol. Preserve the single-user JWT URL path and the existing rule that authorization 403 is not treated as an expired session.

## Touches

- tasks/gap-shared-instance-ws-session-revalidation-and-reconnect.md
- src/App.tsx
- src/modules/auth/shared-instance/sharedInstanceSession.ts
- src/modules/auth/shared-instance/sharedSessionProbe.ts (new)
- src/modules/auth/context/AuthContext.tsx
- src/shared/context/WebSocketContext.tsx
- src/shared/context/webSocketConnection.ts (new)
- src/shared/context/webSocketFreshness.ts (new)
- src/shared/context/webSocketHello.ts (new)
- src/shared/api/requests.ts
- src/shared/tests/webSocketContext.test.tsx
- src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx (new)
- e2e/shared-instance-ws-session-recovery.spec.ts (new)
- playwright.config.ts
- server/shared/tests/architecture-ratchet.baseline.json

## Verification

Focused client tests: `npx vitest run src/shared/tests/webSocketContext.test.tsx src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx src/shared/tests/sharedLayerIsolation.test.tsx` → 3 files, 17 tests passed. The auth test names all four probe outcomes (200 valid / 401 lapsed / 403 denied / 5xx+network unavailable) and only 401 clears the per-tab identity/CSRF and asks the provider to leave the authenticated UI. The WebSocket tests prove repeated online/focus/visible signals open exactly one replacement socket and announce one `websocket_reconnected`, an elapsed announced heartbeat window replaces a half-open socket exactly once (and no further socket once the replacement has announced nothing), a `lapsed` revalidation stops recovery, and a pending send is never replayed (`chat.send` frames stay at one).

Adjacent regression: `npx vitest run src/modules/chat/tests/sendDelivery.test.ts src/modules/chat/tests/pendingDeliveriesSnapshot.test.tsx src/modules/auth/tests/clientClockCannotExpireSession.test.tsx src/modules/auth/tests/sessionLapsePolicy.test.tsx` → 47 passed (correlated-ack / one-row retry / lapse policy stay green).

`npm run typecheck` (client + server + scripts) → exit 0. `git diff --check` → exit 0.

Architecture ratchets: `server/shared/tests/architecture-ratchet.test.ts` all green (lineBudget total 312980→312783, falls; every new file ≤260; godPackages, duplicates, oversize/hook/entity dimensions unchanged). `server/shared/tests/frontend-import-cycle-budget.test.ts` → 15/15 pass (directory/module/file/entity graphs equal their pins; the extraction adds no cycle).

Real isolated shared-instance browser run at implementation commit `6ed63a30d2808266d230d03aa92bcdd3ad6229fd` (`npx playwright test e2e/shared-instance-ws-session-recovery.spec.ts --workers=1` → `1 passed (29.5s)`). The spec spawns the shipped server with `SHARED_INSTANCE=1` over a throwaway SQLite DB and the shipped Vite client, signs in through the real login form (cookie present, `localStorage['auth-token']` null), opens the seeded session (real `chat.subscribe`), then reads only browser/server facts via Playwright WebSocket framesSent:
- leg 1 (transport loss): `probeBefore=200 probeAfterRecovery=200 openedSockets=3 subscriptions=2 chatSendFrames=0 reloaded=false` — exactly one replacement socket and one re-subscription, no send replay, same document (no reload).
- leg 2 (server-side revocation): `probeAfterRevoke=401 openedSockets=3 chatSendFrames=0 loginFormVisible=true reloaded=false` — the cookie is refused, the page returns to the sign-in form without a manual reload, and no further socket is opened.
Socket lifecycle head: two expected pre-interruption opens (login page + seeded-session page), one recovery open, then none after revocation; every `chat.send` count is 0.

`registry-bare-filename-scan.js --check --root <worktree>` is RED with the pre-existing known-sample message (`supervisor-bus-identity.sh` not found; this repo carries no quay `plugin/scripts` universe). The same RED reproduces on develop before this change, so it is environmental/not-applicable for this repo and no carrier was fabricated.

该轴仍暗,理由: 本变更的 L_G 由 frontend-import-cycle-budget 断言等于既有 pin（未新增环），该测试不打印计数，故无可用数字读数；L_D 无本变更对应读数。

Pin freshness re-run after lowering the census: `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet-pin-freshness.test.ts` → 4/4 pass (lineBudget <total> pin=312783 measured=312783; the re-pinned grandfathered entries and the RECORDED CHANGE paragraph live in `architecture-ratchet.baseline.json`, now declared in Touches). The adjacent import-cycle budget test stays green. Pre-merge gate: `anti-drift-touches-check.js` → ANTI-DRIFT OK (13 actual files within 15 Touches globs); `registry-bare-filename-scan.js` → exit 1 with the same pre-existing `supervisor-bus-identity.sh` known-sample message that reproduces on develop (no `plugin/scripts` universe in this repo), recorded as not-applicable rather than fabricating a carrier.

## Blocker

**2026-12-20T10:20:34.719Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312980 measured=312783 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：1c631947-6339-46e0-8208-d3541476790f
