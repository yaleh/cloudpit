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

<!-- dedup-ref --> Kept separate from ready task `gap-shared-instance-ui-rest-routes-observed-denials`: that task classifies remaining REST request shapes; this task provides the auth/session handoff and isolated headless MCP flow. They share the REST inventory and contract surfaces, so Quay's Touches scheduler will serialize those edits.

## Plan
1. Add a shared-instance browser-session grant issued only from the caller's authenticated session. The target account and role are derived server-side from that principal; the request cannot choose a user or role. A grant is random, hash-only at rest, single-use, expires within 15 minutes, and supports explicit revocation. Exchange must re-read account status and session version/role, then create a short-lived ordinary shared-instance session cookie and return only the public identity and CSRF value needed by that browser tab. The resulting session must use the same live account/role checks as normal shared cookies for REST and WebSocket; it must not become a bypass around the existing gate.
2. Add an isolated headless Playwright MCP runner that accepts a one-time grant from a private 0600 file (not argv, URL, general environment, MCP tool arguments, or stdout), exchanges it same-origin, and drives the browser over MCP stdio with a fresh isolated profile. Close the profile and delete the local ticket file after use; capture only redacted status/role/readings.
3. Add production-wiring and security tests for all three existing roles, grant lifecycle, live role/status changes, default-deny, and cookie WebSocket authorization. Exercise only temporary DB/test-session data; do not create or leave a dedicated test account in the live shared-instance DB.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/websocket/tests/shared-instance-wiring.test.ts` exits 0. Across Reader, Writer, and Owner fixtures in a throwaway DB, the issuer derives userId/role from the current principal, cannot mint for another account or select a higher role, and exchange produces a cookie-authenticated principal with exactly the same role.
- [x] The same focused auth tests prove the grant lifetime is at most 15 minutes, only a hash is persisted, first exchange succeeds once, replay/expiry/revocation fail closed, and disabled or role/session-version-changed accounts cannot use the grant or resulting session. No raw ticket or cookie value appears in captured server logs.
- [x] A real headless MCP run uses an isolated browser profile and an actual Playwright MCP JSON-RPC handshake (`serverInfo.name` identifies Playwright and a required browser tool call succeeds); the MCP page reaches `/session/<seeded-test-session>`, `/api/shared-instance/session` reports the issuing role, and the app WebSocket upgrades with HTTP 101 using the issued HttpOnly cookie, without a JWT query. The run uses a throwaway shared-instance DB and seeded test session, not production session data or a persistent dedicated account.
- [x] The isolated MCP role matrix proves Reader can read but cannot perform a protected write, Writer can perform the permitted test draft/chat write but cannot reach Owner-only account pages/actions, and Owner can reach Owner-only pages; denied actions are refused before their handlers and no write touches another user's test data.
- [x] Expired/revoked grant and a role/status change each make the isolated browser's next protected REST request fail with the stable unauthenticated/forbidden response and its next WebSocket upgrade/frame fail closed; existing direct shared-cookie WS authorization remains green.
- [x] The MCP transcript/evidence artifact contains the request path, role, status, WebSocket handshake, and MCP handshake/tool names but no ticket, cookie, CSRF value, JWT, password, or user-specific content; `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence <artifact>` exits 0.
- [x] `node scripts/shared-instance/entry-audit.mjs --check`, `node scripts/shared-instance/security-audit.mjs --check`, `npm run typecheck`, and `git diff --check` all exit 0; shared-instance contract/architecture line-budget gates remain green.

## DoD
A developer can authorize an isolated headless MCP browser from their own existing shared-instance account and role, inspect role-allowed UI pages, establish the same cookie-authenticated WebSocket as the SPA, and exercise only explicitly permitted test data. There is no dedicated live test account, no cross-role impersonation, and no long-lived cookie/JWT/ticket persisted in MCP tool transcripts, URLs, logs, evidence, or the repository. The grant is one-use, time-bounded, revocable, and account disable/role changes remain effective.

## Evidence
Focused AC command (after merging develop, implementation commit `a350457a5`): `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-browser-session.test.ts server/modules/auth/tests/shared-instance-rest.test.ts server/modules/websocket/tests/shared-instance-wiring.test.ts` → 32 tests / 32 pass / 0 fail. The new criterion proves all three roles mint for their OWN id/role even when the request body names another userId/higher role; exchange returns the same role; grant TTL ≤ 900000 ms; `token_hash` is the SHA-256 of the ticket and no column holds the raw value; first exchange wins once (two racing exchanges → [200, 401]); expiry at `expiresAt+1`, explicit revocation, disable, role change and `session_version` change all refuse; an exchanged cookie is refused 403 after a downgrade (handler not reached) and 401 after disable; `createWebSocketAuthorizer` accepts the exchanged and direct login cookies and refuses forged/disabled ones; captured console output contains no ticket, cookie or CSRF value.

Real headless MCP acceptance: `node scripts/shared-instance/mcp-browser-session.mjs --acceptance --out docs/evidence/shared-instance-headless-browser-session/latest.json` builds the shipped REST wiring + WebSocket composition over a throwaway SQLite DB with a seeded `hbs-seeded-test-session`, writes each one-time ticket to a 0600 file, exchanges it, and drives a fresh isolated Playwright MCP (`serverName=Playwright 1.67.0-alpha`, `browser_navigate` + `browser_evaluate` succeeded) over stdio. Readings: Reader/Writer/Owner each reached `/session/hbs-seeded-test-session` (200), `/api/shared-instance/session` reported the issuing role (200), and `/ws` upgraded HTTP 101 with the issued HttpOnly cookie and no URL query; Reader's writes were 403 with `reachedHandler=false`, Writer's project/draft writes 200 and owner page 403, Owner's account page 200. After disabling the Reader the next read was 401 and the upgrade failed; after downgrading the Writer the next write was 403 and the next `chat.send` frame was `AUTHORIZATION_DENIED`; direct login-cookie WS stayed green. Grant replay/revocation → 401, an unused grant minted before the disable → 401, expiry enforced, cross-user revoke refused; foreign account rows and a foreign session were unchanged. The commit-time artifact is validated by `node scripts/shared-instance/mcp-browser-session.mjs --check-evidence docs/evidence/shared-instance-headless-browser-session/latest.json` → exit 0 (secret-shaped key/value scan included). Script criterion `node --test scripts/shared-instance/tests/mcp-browser-session.test.mjs` → 6/6 pass (positive control plus 17 matrix mutations, 6 secret mutations, CLI exit codes, result parser, 0600/no-stdout source checks).

Gates after merging develop: `node scripts/shared-instance/entry-audit.mjs --check` → 117 entries, exit 0; `node scripts/shared-instance/permission-ratchet.mjs --check` → unclassified=0, exit 0; `node scripts/shared-instance/security-audit.mjs --check` → 117 entries, static 8/8, controls 26/26, findings 1 fixed, exit 0; `npm run typecheck` (root + server + scripts) exit 0; `git diff --check` exit 0; `architecture-ratchet` + `server-import-cycle-budget` → 26/26 pass, every new file ≤ 260 lines (`auth.routes.ts` 254, `contract.ts` 257, split leaves 32/34/79/93), no new import cycle; `scripts/shared-instance/tests/` baseline row added for the new server test file.

`registry-bare-filename-scan.js --check --root <worktree>` is RED with the known-sample message (`supervisor-bus-identity.sh` not found by scan). This repo carries no quay `plugin/scripts` universe; the canary is absent from the tree by construction, so the same red reproduces on develop independently of this change. Recorded not-applicable; no carrier was fabricated.

Merge-repair round (2026-12-20, after merging develop `62bdb5d97` into the task branch): the develop baseline A/B named three task-introduced reds and all are now fixed with committed evidence. `static/lint` — the only `: error ` row was this task's own `scripts/shared-instance/mcp-browser-session.mjs:40` unused `node:fs` `statSync` import; removed, `npm run lint` exit 0 (warnings only). `server/shared/tests/architecture-ratchet-pin-freshness.test.ts` — the merged tree measures `lineBudget.totalLines` 312782 against a stale 312783 pin; the census entry `server/modules/database/schema.ts` falls 767 → 766 because the grants table schema replaces the retired api_keys comment, so that pin and the grandfathered total are re-pinned to their measured values (pin-lowering only, no threshold raised) and both `architecture-ratchet.test.ts` 10/10 and the freshness criterion 4/4 pass. `server/modules/auth/tests/shared-instance-contract.test.ts` — a coupled fixture of this task's catalog addition: the self-service table listed `session.handoff` twice in the Reader role matrix (deduped to one via a `Set` in `contract.ts`) and the declared-operation enumeration now includes `browserSession.handoff-issue|handoff-revoke` (41 → 43) with the documented write-class/Reader-reachable carve-out; 7/7 pass. Re-verified on the merged tree: the focused AC command → 34 tests / 34 pass / 0 fail; the real isolated Playwright MCP acceptance re-ran end to end (`roles=reader:200/101,writer:200/101,owner:200/101 grants=replay401/revoked401/expirytrue ws=101 session=/session/hbs-seeded-test-session`) and the regenerated artifact passes `--check-evidence` (exit 0); script tests 6/6; entry-audit 117 entries / permission-ratchet unclassified=0 / security-audit static 8/8 controls 26/26; `npm run typecheck` and `git diff --check` exit 0.

- L_G architecture-ratchet: lineBudget_total=312782 pinned=312782 grandfathered=573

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
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts
- scripts/shared-instance/mcp-browser-session.mjs (new)
- scripts/shared-instance/tests/mcp-browser-session.test.mjs (new)
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- docs/security/shared-instance.md
- docs/evidence/shared-instance-headless-browser-session/latest.json (new)

## Blocker

**2026-12-20T11:11:51.882Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312783 measured=312782 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/modules/auth/tests/shared-instance-contract.test.ts,static/lint changed=-]
- run_id：wk-prod-anchor
- session_id：66be2e36-95ab-4aa1-af6c-3069f83dbe64
