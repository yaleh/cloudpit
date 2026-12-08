---
id: gap-agy-service-profile-settings
title: Add secure named agy service profiles to settings
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-gateway-auth-contract
---
## Proposal
Replace the single Gemini-compatible endpoint/key setting with named agy service profiles while preserving an implicit Google Official profile and compatibility with the existing Google native authentication route. Gateway profiles carry a base URL, validated wire protocol, and write-only secret. Secret persistence remains in 0600 files with masked reads, set-only writes, and revision/CAS semantics; status must distinguish Google native auth from the configured state of each gateway profile. ACP gateway authentication is a separate route and must not be conflated with legacy Gemini-compatible endpoint auth.

## Plan
After the gateway-auth contract task, update the agy settings schema, store, service, routes, module wiring, and Settings UI/hook as one cohesive settings deliverable. Preserve or explicitly migrate legacy settings without exposing keys in responses. Add focused backend and UI tests for profile validation, secret masking/write-only behavior, file permissions, revision conflicts, and separate auth status. Keep model catalog discovery and session binding for downstream tasks.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-settings.test.ts server/modules/providers/tests/agy-custom-endpoint.test.ts` exits 0 with positive and negative profile validation, secret-read masking, set-only secret writes, and revision/CAS conflict assertions.
- [x] `rg -n "GOOGLE_GEMINI_BASE_URL|GEMINI_API_KEY|wireProtocol|serviceProfiles|revision" server/modules/providers src` exits 0 and finds legacy migration/compatibility handling plus validated named profile settings; `rg -n "secret:[[:space:]]*['\"]|apiKey:[[:space:]]*['\"]" server/modules/providers/tests/agy-settings.test.ts` exits 1.
- [x] `rg -n "0600|mode:[[:space:]]*0o600|mode:[[:space:]]*384" server/modules/providers` exits 0 and the agy settings test verifies the persisted secret file mode is exactly 0600 in a temporary home.

## DoD
A settings round-trip using a temporary HOME proves multiple gateway profiles persist with restrictive permissions, masked reads and set-only key updates, and stale revisions are rejected without mutation. The UI exposes profile identity and distinct auth status without returning or rendering secret values; legacy Google-compatible configuration remains distinguishable from ACP gateway auth.

## Evidence
- AC1 exactly as written: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-settings.test.ts server/modules/providers/tests/agy-custom-endpoint.test.ts` → tests 15 / pass 15 / fail 0. The six `agy-settings.test.ts` cases cover: implicit Google Official reading; multi-profile persistence with 0600 secrets and masked reads; set-only secret writes (omitted/blank keeps, non-blank rotates); stale revision = 409 with neither the document nor a secret mutated; named 400s for reserved id, unknown kind/field, duplicate ids, bad base URL, `genai`/`gemini`/empty wire protocol, bad secret type; legacy `gemini-compatible` profile distinguishable from `gateway-acp` and migrated on first save. The custom-endpoint file adds the compatibility reading over the same legacy document.
- AC2 exactly as written: first `rg` exits 0 (541 matching lines in `server/modules/providers` + `src`); the negative `rg` over `agy-settings.test.ts` exits 1 with 0 matches (secrets are constants, never inline quoted literals).
- AC3 exactly as written: `rg -n "0600|mode:[[:space:]]*0o600|mode:[[:space:]]*384" server/modules/providers` exits 0 (20 matches); `agy-settings.test.ts` asserts `statSync(path).mode & 0o777 === 0o600` for two gateway secret files and the profiles document itself under a `mkdtemp` HOME.
- UI evidence: `npx vitest run src/modules/settings/tests/agyServiceProfilesUi.test.tsx` → 3/3 pass: Google Official has `google-native` auth and no editable URL/secret; `gateway-acp` vs `gemini-api-key` badges stay distinct; no secret value is rendered and every secret input starts blank; save omits a blank secret (set-only), never sends the implicit Google profile, and preserves the migrated legacy model-selection fields.
- Sibling gates: `npm run typecheck` exit 0; `npx oxlint` over every changed file exit 0; `server/modules/settings/tests/*` (43 tests) and the four settings-tab UI test files (22 tests) pass; `server-import-cycle-budget` + `frontend-import-cycle-budget` + `architecture-ratchet` → 35 tests pass, 0 fail. The new `settings.routes.ts → providers barrel` edge does not close a directory SCC.
- ADR-007 dark-axis record — both readings measured on this commit:
  - L_D phase-declare: docLines=0 codeLines=2466 ratio=0.000 verdict=PASS (`/tmp/agy-prof-numstat.txt`, diff vs develop merge-base)
  - L_G server-import-cycle-budget: cycles=0 (directory `sccs=[]`; files=734, staticEdges=2944, dynamicEdges=4, nodes=113, unresolvedInternal=17 of budget 19, nonLiteralDynamic=2; the four pre-existing file-level SCCs remain inside the committed baseline)
- Layout note: the authored Touches named `src/components/settings/AgySettings.tsx`, `src/hooks/useAgySettings.ts` and `src/locales/en/settings.json`, but this checkout's settings surface lives under `src/modules/settings/**` and locales under `src/modules/i18n/locales/**`; the Touches below name the real files that were written.

## Touches
- server/modules/providers/agy-settings.schema.ts (new)
- server/modules/providers/agy-settings-store.ts (new)
- server/modules/providers/agy-settings-service.ts (new)
- server/modules/providers/agy-settings-routes.ts (new)
- server/modules/providers/agy.module.ts (new)
- server/modules/providers/index.ts
- server/modules/providers/tests/agy-settings.test.ts (new)
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/settings/settings.routes.ts
- src/modules/settings/hooks/useAgyServiceProfiles.ts (new)
- src/modules/settings/tabs/agents-settings/sections/content/AgyServiceProfilesContent.tsx (new)
- src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx
- src/modules/settings/tests/agyServiceProfilesUi.test.tsx (new)
- src/modules/i18n/locales/en/settings.json
- tasks/gap-agy-service-profile-settings.md