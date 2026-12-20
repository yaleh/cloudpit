---
id: gap-shared-instance-device-flow-remembered-browser
title: Let a device-flow approval remember the MCP browser for at most seven days
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - feature
parent: null
children: []
extra:
  schema: execution
---
## Proposal
The short-lived handoff and the server-mediated device flow deliberately clamp every browser-session cookie to fifteen minutes: `server/modules/auth/shared-instance/browser-session-handoff.ts:77-78` reads `Math.min(deps.grantTtlMs ?? 15min, 15min)` and `Math.min(deps.sessionTtlMs ?? 15min, 15min)`, and the device flow reuses that mint, so an approved device request always yields a fifteen-minute cookie. That ceiling was right for one-off observation, but the persistent Playwright MCP profile must now stay signed in across an ordinary development week. Without a longer tier, the user re-approves every fifteen minutes; the only workaround today is copying the user's ordinary seven-day cookie into the profile, which duplicates an ambient credential, shares the user's browser session row, and requires pasting a secret into a chat.

Replace the clamp with an explicit two-tier policy chosen at approval time: the default stays fifteen minutes, and an explicit "remember this MCP browser" consent issues at most seven days. The lifetime is decided server-side when the user approves the device request and is stored on the one-time grant, so the unauthenticated poll/exchange path cannot name, choose or upgrade a lifetime. The remembered cookie remains an ordinary HttpOnly/Secure/SameSite=Strict shared-instance session with the same revocation semantics (logout, session-version bump, account disable, role change).

<!-- dedup-ref --> This extends done `gap-shared-instance-mcp-device-flow` (the transport) and done `gap-shared-instance-headless-browser-session` (the ticket/cookie primitive); it changes only the cookie lifetime policy and its consent surface, not the flow, the transport, or the identity binding.

## Plan
1. Replace both `Math.min(...)` clamps in `browser-session-handoff.ts` with named tiers: `BROWSER_SESSION_STANDARD_TTL_MS = 15 minutes` and `BROWSER_SESSION_REMEMBERED_TTL_MS = 7 days`. `issue()` takes an explicit `lifetime: 'standard' | 'remembered'` (default `standard`), writes the resolved `session_ttl_ms` onto the grant row, and keeps the ticket TTL at fifteen minutes regardless. `exchange()` reads the stored `session_ttl_ms` and passes it to `sessions.issue()`; no request-supplied value is consulted.
2. Add the storage: `session_ttl_ms INTEGER NOT NULL DEFAULT 900000` on `shared_instance_browser_session_grants` and `remembered INTEGER NOT NULL DEFAULT 0` on `shared_instance_browser_session_device_requests`, in the schema module for fresh databases plus a guarded `PRAGMA table_info` + `ALTER TABLE` migration invoked from `init-db.ts` (migrations.ts and schema.ts are grandfathered line-budget files and must not grow).
3. Device flow: `decide()` accepts a strictly boolean `remember` (anything else is a 400), stores it on the request row, and `poll()` passes the matching lifetime into `handoff.issue()`. The lookup view gains the two labelled lifetimes so the page renders policy from the server rather than duplicating constants.
4. Approval page: show the approving role (already present) and the lifetime that will be issued, with an unchecked "Remember this MCP browser for 7 days" control; the primary button states the lifetime it will grant (15 minutes or 7 days). The decision body carries `remember`.
5. Tests and docs: update the fifteen-minute ceiling assertion, add standard/remembered exchange TTL readings, seven-day and fifteen-minute expiry, session-version invalidation before and after exchange, and a no-secret-in-logs check; document the tiers, consent, ceiling and revocation in `docs/security/shared-instance.md`.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts` exits 0 and proves: a standard approval exchanges to a cookie with `Max-Age=900`, a remembered approval to `Max-Age=604800`; the one-time ticket itself still expires within fifteen minutes in both tiers; the grant row records the lifetime; and an exchange that supplies an extra lifetime field or a different value cannot change the issued TTL.
- [x] `npx vitest run src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx` exits 0 and asserts the approval page shows the role and the default lifetime (15 minutes), offers an unchecked "remember 7 days" control, sends `remember:true` only when checked, and states the granted lifetime after approval.
- [x] The same server suite proves a remembered session refuses at seven days plus one millisecond and a standard session refuses at fifteen minutes plus one millisecond on the injected clock; a session-version change after issue but before exchange refuses the exchange, and a session-version change after exchange makes the remembered cookie stop authenticating REST and WebSocket; captured logs contain no device code, user code, ticket, cookie, CSRF token or password.
- [x] An isolated instance over a throwaway database (built server, no live data) completes authorize → approve with remember → poll → exchange by real HTTP: the exchanged `Set-Cookie` carries `Max-Age=604800`, `GET /api/shared-instance/session` answers 200 for the approving role, and `/ws` upgrades 101; the same run without remember carries `Max-Age=900`; the exact commands and readings are recorded in Evidence.
- [x] `docs/security/shared-instance.md` documents both tiers, that remember is explicit and unchecked by default, the seven-day ceiling, the ordinary revocation paths, and that evidence artifacts carry no secret; `npm run typecheck` and `git diff --check` exit 0, and the existing device-flow acceptance/evidence checks remain green.
- [x] The new build is deployed to `cloudpit-server.service`; the service is active and the health SHA on `https://dev-yaleh-72f1.cloudpit.dev` and `https://cloudpit.lrfz.com` equals the built commit; the deployed `/device` page serves the remember control.
- [ ] On the deployed public origin the user approves a device request with remember checked, and the runner reports a remembered session whose cookie says `Max-Age=604800`, with `/api/shared-instance/session` 200 and `/ws` 101（待外部）.

## DoD
A developer starts the existing device-flow runner, opens the printed verification URI in an already-signed-in browser, sees the origin, session, role and the two lifetimes, and ticks "remember this MCP browser for 7 days" before approving. The runner exchanges the one-time ticket for an ordinary shared-instance cookie that lives at most seven days, while an approval without the tick still yields the fifteen-minute cookie. The lifetime is recorded server-side on the grant and cannot be chosen or upgraded by the runner; logout, a session-version bump, a role change and account disable all invalidate the remembered session exactly as they do a normal login. No secret is copied, logged, or written to evidence.

## Evidence
Worktree `gap-shared-instance-device-flow-remembered-browser`, committed implementation `d2b43f4cee6d201d4bc12ee31573b31b419b5b51` (parent `ea36d5275` = develop tip).

- **AC1** — `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts` → `tests 16 / pass 16 / fail 0`, exit 0. Readings: standard exchange `Set-Cookie Max-Age=900`; remembered exchange `Max-Age=604800`; both the remembered and standard one-time tickets report `expiresAt - now <= 900000`; grant row `session_ttl_ms` = `604800000` (remembered) and `900000` (direct standard); an exchange POST whose body carried `{lifetime:"remembered", sessionTtlMs:604800000}` still answered `Max-Age=900` (no lifetime input is consulted).
- **AC2** — `npx vitest run src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx` → `8 passed`, exit 0. Asserts the role, the default "15 minutes", an unchecked "Remember this MCP browser for 7 days" control, `remember:true` sent only when ticked (and never on deny), and the granted lifetime ("7 days"/"15 minutes") stated after approval.
- **AC3** — same server suite: remembered cookie refused at `7 days + 1 ms`, standard refused at `15 min + 1 ms` on the injected clock; a session-version change after issue but before exchange → `exchange() === null`; after exchange → REST `/api/projects` 401 and `/ws` upgrade `null`; captured console output contains none of the device code, user code, ticket, cookie, CSRF token or password.
- **AC4** — `npm run build` produced `dist-server/build-info.json` `gitSha=d2b43f4cee…`; a throwaway database was provisioned with `scripts/shared-instance/provision-accounts.mjs`; the built server ran on `127.0.0.1` with `SHARED_INSTANCE=1` + isolated `HOME`/`DATABASE_PATH` (`/health buildSha=d2b43f4cee…`). Real HTTP authorize → lookup → decision(remember) → token → exchange: `Set-Cookie Max-Age=604800` (≈7.0 days), `GET /api/shared-instance/session` 200 role `owner`, `/ws` 101. The same run without `remember`: `Max-Age=900` (≈15 min), `/session` 200, `/ws` 101.
- **AC5** — `docs/security/shared-instance.md` documents both tiers, explicit unchecked consent, the seven-day ceiling, tier clamping, and the revocation paths. `npm run typecheck` exit 0; `git diff --check` exit 0; existing artifacts green: `mcp-browser-session.mjs --check-evidence docs/evidence/shared-instance-headless-browser-session/device-flow-latest.json` → `ws=101 transport=https-polling` exit 0, and `…/latest.json` → `roles=3 ws=101` exit 0.
- **AC6** — built commit `d2b43f4cee…` promoted into `cloudpit-server.service`; `systemctl --user is-active` = `active`; `https://dev-yaleh-72f1.cloudpit.dev/health` and `https://cloudpit.lrfz.com/health` both report `buildSha=d2b43f4cee6d201d4bc12ee31573b31b419b5b51`; the deployed bundle `/assets/index-CYLry8zU.js` contains "Remember this MCP browser for".
- **AC7** — external: a human must approve a device request with remember checked on the deployed public origin (marked 待外部; not claimed here).
- 该轴仍暗,理由:本任务只改设备授权的 cookie 生命周期与两个表的新列，未运行 archguard 依赖/环测量

## Touches
- tasks/gap-shared-instance-device-flow-remembered-browser.md
- server/modules/auth/shared-instance/browser-session-handoff.ts
- server/modules/auth/shared-instance/browser-session-grants.store.ts
- server/modules/auth/shared-instance/browser-session-device-flow.ts
- server/modules/auth/shared-instance/browser-session-device-contract.ts
- server/modules/auth/shared-instance/browser-session-device-requests.store.ts
- server/modules/database/shared-instance-grants.schema.ts
- server/modules/database/browser-session-grant-lifetime.migration.ts (new)
- server/modules/database/init-db.ts
- src/modules/auth/BrowserSessionDeviceAuthorization.tsx
- src/modules/auth/tests/browserSessionDeviceAuthorization.test.tsx
- server/modules/auth/tests/shared-instance-browser-session.test.ts
- docs/security/shared-instance.md

## Blocker

**2026-12-20T23:50:17.674Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget server/modules/auth/shared-instance/browser-session-device-flow.ts 基线外→263 — 新文件不得超过 260 行 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：a4afee34-1090-4316-905c-db7d1a1f1f3e
