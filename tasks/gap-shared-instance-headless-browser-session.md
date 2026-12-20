---
id: gap-shared-instance-headless-browser-session
title: Provide a short-lived role-bound session handoff for isolated headless
  MCP browsers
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
Shared-instance authentication is based on the HttpOnly `cp_shared_session` cookie, with the tab's public identity and CSRF copy in sessionStorage. A headless MCP browser in an isolated profile does not inherit the user's live browser session; a legacy JWT minted through `/api/auth/refresh` is not accepted as the shared-instance principal for REST or cookie-authenticated browser WebSockets. The project needs a repeatable way for a user to authorize MCP inspection/interaction as their own current account and role, without copying their long-lived cookie/JWT into the MCP profile, adding a persistent dedicated test account, or elevating Reader/Writer to Owner.

<!-- dedup-ref --> Kept separate from ready task `gap-shared-instance-ui-rest-routes-observed-denials`: that task classifies remaining UI REST request shapes; this task provides the auth/session handoff and isolated headless MCP flow. They share the REST inventory and contract surfaces, so Quay's Touches scheduler will serialize those edits.

## Plan
1. Add a shared-instance browser-session grant issued only from the caller's authenticated session. The target account and role are derived server-side from that principal; the request cannot choose a user or role. A grant is random, hash-only at rest, single-use, expires within 15 minutes, and supports explicit revocation. Exchange must re-read account status and session version/role, then create a short-lived ordinary shared-instance session cookie and return only the public identity and CSRF value needed by that browser tab. The resulting session must use the same live account/role checks as normal shared cookies for REST and WebSocket; it must not become a bypass around the existing gate.
2. Add an isolated headless Playwright MCP runner that accepts a one-time grant from a private 0600 file (not argv, URL, general environment, MCP tool arguments, or stdout), exchanges it same-origin, and drives the browser over MCP stdio with a fresh isolated profile. Close the profile and delete the local ticket file after use; capture only redacted status/role/readings.
3. Add production-wiring and security tests for all three existing roles, grant lifecycle, live role/status changes, default-deny, and cookie WebSocket authorization. Exercise only temporary DB/test-session data; do not create or leave a dedicated test account in the live shared-instance DB.

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/websocket/tests/shared-instance-wiring.test.ts` exits 0. Across Reader, Writer, and Owner fixtures in a throwaway DB, the issuer derives userId/role from the current principal, cannot mint for another account or select a higher role, and exchange produces a cookie-authenticated principal with exactly the same role.
- [ ] The same focused auth tests prove the grant lifetime is at most 15 minutes, only a hash is persisted, first exchange succeeds once, replay/expiry/revocation fail closed, and disabled or role/session-version-changed accounts cannot use the grant or resulting session. No raw ticket or cookie value appears in captured server logs.
- [ ] A real headless MCP run uses an isolated browser profile and an actual Playwright MCP JSON-RPC handshake (`serverInfo.name` identifies Playwright and a required browser tool call succeeds); the MCP page reaches `/session/<seeded-test-session>`, `/api/shared-instance/session` reports the issuing role, and the app WebSocket upgrades with HTTP 101 using the issued HttpOnly cookie, without a JWT query. The run uses a throwaway shared-instance DB and seeded test session, not production session data or a persistent dedicated account.
- [ ] The isolated MCP role matrix proves Reader can read but cannot perform a protected write, Writer can perform the permitted test draft/chat write but cannot reach Owner-only account pages/actions, and Owner can reach Owner-only pages; denied actions are refused before their handlers and no write touches another user's test data.
- [ ] Expired/revoked grant and a role/status change each make the isolated browser's next protected REST request fail with the stable unauthenticated/forbidden response and its next WebSocket upgrade/frame fail closed; existing direct shared-cookie WS authorization remains green.
- [ ] The MCP transcript/evidence artifact contains the request path, role, status, WebSocket handshake, and MCP handshake/tool names but no ticket, cookie, CSRF value, JWT, password, or user-specific content; `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <artifact>` exits 0.
- [ ] `node scripts/shared-instance/entry-audit.mjs --check`, `node scripts/shared-instance/security-audit.mjs --check`, `npm run typecheck`, and `git diff --check` all exit 0; shared-instance contract/architecture line-budget gates remain green.

## DoD
A developer can authorize an isolated headless MCP browser from their own existing shared-instance account and role, inspect role-allowed UI pages, establish the same cookie-authenticated WebSocket as the SPA, and exercise only explicitly permitted test data. There is no dedicated live test account, no cross-role impersonation, and no long-lived cookie/JWT/ticket persisted in MCP tool transcripts, URLs, logs, evidence, or the repository. The grant is one-use, time-bounded, revocable, and account disable/role changes remain effective.

## Touches
- tasks/gap-shared-instance-headless-browser-session.md
- server/modules/auth/auth.routes.ts
- server/modules/auth/shared-instance-browser-session.routes.ts (new)
- server/modules/auth/shared-instance/sessions.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/auth/shared-instance/browser-session-handoff.ts (new)
- server/modules/auth/shared-instance/browser-session-grants.store.ts (new)
- server/modules/auth/shared-instance/self-service-operations.ts (new)
- server/modules/database/schema.ts
- server/modules/database/shared-instance-grants.schema.ts (new)
- server/modules/auth/tests/shared-instance-browser-session.test.ts (new)
- server/modules/websocket/tests/shared-instance-wiring.test.ts
- scripts/shared-instance/mcp-browser-session.mjs (new)
- scripts/shared-instance/tests/mcp-browser-session.test.mjs (new)
- scripts/suite-duration-baseline.tsv
- docs/security/shared-instance.md
- docs/evidence/shared-instance-headless-browser-session/latest.json (new)