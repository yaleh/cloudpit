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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exits 0, and the auth test covers three arms: the real nested `{token:{access_token:"…"}}` shape reports `authenticated:true` with `method` taken from `auth_method` and `email` taken from `id_token_email`; the legacy flat `{token:"…"}` shape still reports `authenticated:true`; a nested shape with an empty `access_token` reports `authenticated:false` with a non-empty `error`.
- [ ] `grep -n "access_token" server/modules/providers/list/agy/agy-auth.provider.ts server/modules/providers/tests/agy-read-facets.test.ts` exits 0, proving the reader resolves the nested field and the fixture no longer covers only the flat shape.
- [ ] `npx tsc --noEmit -p server/tsconfig.json` exits 0.

## DoD
The production `AgyProviderAuth` reader, run against the real `~/.gemini/antigravity-cli/antigravity-oauth-token` on this host, reports `authenticated:true`, a non-empty `email` equal to the file's `id_token_email`, and `method:"consumer"`; the serviced `GET /api/providers/agy/auth/status` (an isolated instance is enough) returns the same reading, and Settings → Agents no longer presents the agy provider as signed out. The token file is read-only throughout: its SHA256 before and after is identical. Passing unit tests alone is necessary but not sufficient.

## Touches
- server/modules/providers/list/agy/agy-auth.provider.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- tasks/gap-agy-auth-status-nested-token.md