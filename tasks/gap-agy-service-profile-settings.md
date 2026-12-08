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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-settings.test.ts server/modules/providers/tests/agy-custom-endpoint.test.ts` exits 0 with positive and negative profile validation, secret-read masking, set-only secret writes, and revision/CAS conflict assertions.
- [ ] `rg -n "GOOGLE_GEMINI_BASE_URL|GEMINI_API_KEY|wireProtocol|serviceProfiles|revision" server/modules/providers src` exits 0 and finds legacy migration/compatibility handling plus validated named profile settings; `rg -n "secret:[[:space:]]*['\"]|apiKey:[[:space:]]*['\"]" server/modules/providers/tests/agy-settings.test.ts` exits 1.
- [ ] `rg -n "0600|mode:[[:space:]]*0o600|mode:[[:space:]]*384" server/modules/providers` exits 0 and the agy settings test verifies the persisted secret file mode is exactly 0600 in a temporary home.

## DoD
A settings round-trip using a temporary HOME proves multiple gateway profiles persist with restrictive permissions, masked reads and set-only key updates, and stale revisions are rejected without mutation. The UI exposes profile identity and distinct auth status without returning or rendering secret values; legacy Google-compatible configuration remains distinguishable from ACP gateway auth.

## Touches
- server/modules/providers/agy-settings.schema.ts (new)
- server/modules/providers/agy-settings-store.ts (new)
- server/modules/providers/agy-settings-service.ts (new)
- server/modules/providers/agy-settings-routes.ts (new)
- server/modules/providers/agy.module.ts (new)
- server/modules/providers/tests/agy-settings.test.ts (new)
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- src/components/settings/AgySettings.tsx (new)
- src/hooks/useAgySettings.ts (new)
- src/locales/en/settings.json (new)
- tasks/gap-agy-service-profile-settings.md