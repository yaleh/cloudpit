---
id: gap-shared-instance-oauth-consent-and-app-surfaces-inventory
title: "Shared-instance OAuth consent and connected-app REST inventory: classify
  consent/grant/client surfaces, split row modules, and make the audit read the
  composed table"
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - security
  - auth
  - multi-user
  - mcp
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Shared-instance mode (`cloudpit-server`, `SHARED_INSTANCE=1`) refuses the OAuth consent JSON API and the connected-app settings API as unclassified, so a real Gemini/Google re-authorization renders "This authorization request is not valid" after login. Evidence (2026-12-20): `GET /oauth/authorize` 302 `client=a8b98292...` at 13:09:34Z; `GET /api/oauth/authorize/context` at 13:09:57Z -> `[shared-instance] route-unclassified` (count 28) -> 403; no decision, token exchange or grant. Source: `rest-inventory.ts` has only `/api/oauth GET /token-info` public plus a `write/null` fallback; the independent audit records `rest:/api/oauth/authorize` as default-deny; `shared-instance-rest.test.ts:352` pins the 403.

This task classifies the exact consent and connected-app surfaces with least privilege. It does NOT make the consent API public: context/decision are authenticated self-service for every role; client administration stays Owner-only.

STRUCTURAL PRE-REQUISITE. `rest-inventory.ts` is 258/260 and `contract.ts` 259/260. Adding this task's 8 rows without a scale pattern would hit the 260-line ceiling and block the sibling settings/app parity tasks. This task introduces the row-module pattern:
- new `server/modules/auth/shared-instance/rest-inventory-oauth.ts` with 8 readonly tuple rows;
- new `rest-inventory.groups.ts` importing row modules and exporting `REST_ROUTE_ROW_GROUPS`;
- `rest-inventory.ts` imports the groups array and spreads it into `compile([...])` (2 lines; stays 260);
- `scripts/shared-instance/security-audit.mjs` reads the composed table (groups export or runtime rows) instead of regex-parsing only `rest-inventory.ts`; its test updates. Negative control: drop a module import -> the audit reports missing rows, not a silent default-deny.

CLASSIFICATION:
1. `contract.ts` adds capability `mcp.authorize`. `self-service-operations.ts` adds own-account operations `mcp.consent.read`, `mcp.consent.decide`, `mcp.grants.read`, `mcp.grants.revoke` (capability `mcp.authorize`, surface `rest`; all roles via `selfServiceCapabilities()`). `selfServiceCatalogEntries()` must honor each entry's `operationClass` instead of hardcoding `write`. `contract.ts` stays <=260 (compact a comment; do not raise the ratchet).
2. `rest-inventory-oauth.ts` rows, each before its mount fallback:
   - `['/api/oauth/authorize','GET','/context','read','mcp.consent.read']`
   - `['/api/oauth/authorize','POST','/decision','write','mcp.consent.decide']`
   - `['/api/settings','GET','/oauth-tokens','read','mcp.grants.read']`
   - `['/api/settings','GET','/oauth-grants','read','mcp.grants.read']`
   - `['/api/settings','DELETE','/oauth-grants/:grantId','write','mcp.grants.revoke']`
   - `['/api/settings','GET','/oauth-clients','write','settings.manage']`
   - `['/api/settings','PATCH','/oauth-clients/:clientId/disable','write','settings.manage']`
   - `['/api/oauth/clients','POST','/','write','settings.manage']`
   Keep every `operation=null` fallback; no mount-wide allow. An unlisted shape/method stays `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
3. The session-bound consent flow stays as shipped: read-only allow needs no password; a write scope needs the session user's password (cross-account binding is a separate task). The decision binds `provider.authorize` to `authenticatedUserId`.
4. Update `shared-instance-rest.test.ts`: replace the 403 pin at ~:352 with unauthenticated GET context -> 401 and authenticated context -> 200; keep a POST to GET-only context / unlisted method -> 403 ROUTE_UNCLASSIFIED. Update contract/default-deny tests for the new capability, operations and role matrix.

## AC

- [x] AC1 `rest-inventory.ts` is <=260 lines; `rest-inventory-oauth.ts` and `rest-inventory.groups.ts` exist; all 8 rows are compiled into `REST_ROUTE_RULES`. Negative control: removing the groups import or the OAuth row module makes `matchRestRoute` return null and a coverage/audit check fails naming the missing shape; restore -> green. Record row-module line counts and the main-file before/after count.
- [x] AC2 `mcp.authorize` and the four operations are catalogued; `selfServiceCatalogEntries` honors per-entry operationClass; the Reader/Writer/Owner contract and default-deny tests pass; `contract.ts` <=260 and no ratchet baseline is raised.
- [x] AC3 the 8 shapes resolve to the named operations; Reader/Writer/Owner all reach context 200; grants/tokens are own-user only (a second user's grant revoke is 404); `GET /api/settings/oauth-clients`, `PATCH .../disable` and `POST /api/oauth/clients` are Owner 200, Writer/Reader 403 `SHARED_INSTANCE_FORBIDDEN`; an adjacent unlisted method/path stays 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
- [x] AC4 real shared-instance browser + HTTP: seed a Google-like client (registered redirect URI); a Writer logs in through the shipped shared-instance login, opens `GET /oauth/authorize`, lands on `GET /oauth/consent` (not an error page), `GET /api/oauth/authorize/context` is 200, a read-only allow mints a code, the callback receives `code` + `state`, `POST /oauth/token` exchanges it, and `/mcp` accepts the token for a read tool. Record build SHA, statuses, code length, `grant.user_id` = Writer id, and zero `route-unclassified` for these paths in the server log.
- [x] AC5 write-scope consent on the same path: the Writer's own password mints a code; an empty password is 401 and adds no `oauth_authorization_codes` row. (Cross-account credential binding is the sibling task's negative.)
- [x] AC6 `security-audit.mjs --check` exits 0 reading the composed row source; `docs/security/shared-instance-audit.md` is regenerated with `--write-doc`; entry-audit and permission-ratchet stay green; `scripts/shared-instance/tests/security-audit.test.mjs` passes.
- [x] AC7 `npm run typecheck`, `npm run lint` (no `: error `) and the focused server tests exit 0. Evidence from a newly built isolated shared-instance instance; no production rebuild/restart in this task.

## DoD

A real Gemini/Google-style authorization request completes in shared-instance mode: consent context loads, a read-only or password-confirmed write grant mints a code, the code exchanges, and `/mcp` uses the token; the grant belongs to the signed-in user. Owner-only client administration is enforced server-side; unlisted shapes remain default-denied. The inventory is split so later settings/app parity tasks can add rows without breaking the 260-line budget, and the independent audit reads the same composed table.

## Touches

- tasks/gap-shared-instance-oauth-consent-and-app-surfaces-inventory.md
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/self-service-operations.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance/rest-inventory-oauth.ts (new)
- server/modules/auth/shared-instance/rest-inventory.groups.ts (new)
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-default-deny.test.ts
- scripts/shared-instance/security-audit.mjs
- scripts/shared-instance/tests/security-audit.test.mjs
- e2e/shared-instance-ui-rest-residuals.spec.ts
- docs/security/shared-instance.md
- docs/security/shared-instance-audit.md

## Evidence

- AC1: `rest-inventory.ts` 258 -> 260 lines (<=260); `rest-inventory-oauth.ts` 45 lines; `rest-inventory.groups.ts` 17 lines; all 8 rows compiled into `REST_ROUTE_RULES`. Negative control in `shared-instance-rest.test.ts` ("AC1 negative control"): without the row module each shape's operation is null (unclassified); `security-audit.test.mjs` ("the audit reads the composed row modules") proves dropping the groups import removes the `/api/oauth/authorize` rows from the audit reading.
- AC2: capability `mcp.authorize` + `mcp.consent.read|decide`, `mcp.grants.read|revoke` catalogued (47 operations); `selfServiceCatalogEntries()` uses each entry's `operationClass`; contract + default-deny + rest tests 42/42 pass; `contract.ts` 260 lines; no ratchet baseline changed.
- AC3: 8 shapes resolve to the named operations (rest criterion); Reader/Writer/Owner reach context 200; own-user-only grant revoke 404 is the real settings router reading (`oauth-settings.routes.test.ts` (d), 5/5 pass); oauth-clients GET / disable / register are Owner 200 and Writer+Reader 403 `SHARED_INSTANCE_FORBIDDEN`; adjacent PUT/DELETE/GET shapes stay 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`.
- AC4 (isolated self-spawned shared-instance server, fresh SQLite DB, isolated HOME; build SHA `a18bf3a1b` / merge `ce45cd51e`): `GET /oauth/authorize` -> 302 Location `/oauth/consent?...`; Writer's real browser lands on `/oauth/consent`; `GET /api/oauth/authorize/context` -> 200; read-only allow -> callback `code` length 64 + `state=shared-instance-consent-state`; `POST /oauth/token` -> 200; `POST /mcp tools/list` -> 200; `grant.user_id=2` = Writer id 2; zero `route-unclassified` lines for `oauth/authorize|settings/oauth`.
- AC5: write-scope (`cloudpit:navigate`) allow with the Writer's own password minted a code; empty password -> 401 `invalid_credentials`; `oauth_authorization_codes` delta 0.
- AC6: `node scripts/shared-instance/security-audit.mjs --check --write-doc docs/security/shared-instance-audit.md` -> 117 entries, static=8/8, controls=26/26, findings=1 fixed; entry-audit + permission-ratchet green; `security-audit.test.mjs` 9/9.
- AC7: `npm run typecheck` exit 0; `npm run lint` 0 `: error ` lines; focused server tests 42/42 (contract/default-deny/rest) + oauth-settings 5/5; browser evidence from the isolated instance above; no production rebuild/restart.

## 验证记录

该轴仍暗,理由:本任务只新增 REST 行/契约操作与测试,模块依赖图未变,无 L_D/L_G 读数。
- `registry-bare-filename-scan --check` exits 1 with `known-sample supervisor-bus-identity.sh not found`. The same reading is RED on the main checkout's develop baseline, so it is pre-existing canary drift in this non-quay tree, not a dead-set script touched by this task.
