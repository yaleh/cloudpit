---
id: gap-agy-auth-status-nested-token
title: agy auth status misreports signed-out because the reader treats the
  nested OAuth token as a string
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal
`AgyProviderAuth.readOauthToken()` (`server/modules/providers/list/agy/agy-auth.provider.ts:92-97`) decides signed-in state with `readOptionalString(token.token)`, i.e. it expects the `token` field of `antigravity-oauth-token` to be a string. The real on-disk shape written by agy 1.5.30 (`~/.gemini/antigravity-cli/antigravity-oauth-token`) is a nested object: `{"token":{"access_token":"…","token_type":"Bearer","refresh_token":"…","expiry":"…"},"auth_method":"consumer","id_token_email":"…"}`. `readOptionalString` therefore returns undefined for that object, so `GET /api/providers/agy/auth/status` answers `authenticated:false, error:"OAuth token is empty"` even though the very same token file drives a working resident ACP conversation (observed 2026-12-13 in session cbd050b7). The fix is to accept both the flat legacy string and the real nested `token.access_token` shape, keep the flat shape working, and change the regression fixture to the real shape instead of continuing to encode the flat one. The reader stays read-only; no credential is written or logged.

Dedup/granularity: no open task declares the same mechanism or the same Touches (checked with task-granularity-advice). `agy-provider-m1-read-facets` (done) is the task that introduced this reader; this is a distinct correctness gap in it.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exits 0, and the auth test covers three arms: the real nested `{token:{access_token:"…"}}` shape reports `authenticated:true` with `method` taken from `auth_method` and `email` taken from `id_token_email`; the legacy flat `{token:"…"}` shape still reports `authenticated:true`; a nested shape with an empty `access_token` reports `authenticated:false` with a non-empty `error`.
- [x] `grep -n "access_token" server/modules/providers/list/agy/agy-auth.provider.ts server/modules/providers/tests/agy-read-facets.test.ts` exits 0, proving the reader resolves the nested field and the fixture no longer covers only the flat shape.
- [x] `npx tsc --noEmit -p server/tsconfig.json` exits 0.

## DoD
The production `AgyProviderAuth` reader, run against the real `~/.gemini/antigravity-cli/antigravity-oauth-token` on this host, reports `authenticated:true`, a non-empty `email` equal to the file's `id_token_email`, and `method:"consumer"`; the serviced `GET /api/providers/agy/auth/status` (an isolated instance is enough) returns the same reading, and Settings → Agents no longer presents the agy provider as signed out. The token file is read-only throughout: its SHA256 before and after is identical. Passing unit tests alone is necessary but not sufficient.

## Evidence
- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` → 18 tests, pass 18, fail 0 (2026-12-13), including the nested / legacy-flat / empty-nested arms.
- AC2: `grep -n "access_token" server/modules/providers/list/agy/agy-auth.provider.ts server/modules/providers/tests/agy-read-facets.test.ts` → exit 0 (reader line 100 resolves `token.access_token`; fixture lines 173/201/203 exercise it).
- AC3: `npx tsc --noEmit -p server/tsconfig.json` → exit 0.
- DoD reader: production `AgyProviderAuth` (default constructor, real HOME) against the real token file → `{installed:true, provider:"agy", authenticated:true, email:"kubao.huang@gmail.com", method:"consumer"}`; `emailMatches:true` (file `id_token_email`), sha256 before == after (`f12e9386…c442db`).
- DoD serviced: worktree `dist-server` built from this branch, isolated instance (`scripts/isolated-instance.sh`), `GET /api/providers/agy/auth/status` with its token → `{"success":true,"data":{"installed":true,"provider":"agy","authenticated":true,"email":"kubao.huang@gmail.com","method":"consumer"}}`; token SHA256 unchanged before/after.
- DoD UI: Playwright Chromium against the worktree vite dev server proxying that isolated API; Settings → Agents → Antigravity renders "Logged in as kubao.huang@gmail.com" with badge "Connected", no "Not connected", no "OAuth token is empty".
- Read-only: the token file SHA256 is identical before and after every read; nothing in the reader writes or logs the credential.

## ADR-007
该轴仍暗,理由:provider 认证读取的缺陷修复，未触及依赖/目标结构轴，无可测 L_D/L_G 读数。

## Touches
- server/modules/providers/list/agy/agy-auth.provider.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- tasks/gap-agy-auth-status-nested-token.md