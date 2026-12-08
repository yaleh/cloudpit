---
id: gap-agy-gateway-acp-binding
title: Launch and restore agy ACP with the bound service profile
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-profile-bound-model-selection
---
## Proposal
Implement profile-aware resident ACP launch and restoration using the session's persisted service-profile binding. Google Official launches without gateway variables and follows agy's normal Google authentication. A gateway profile gets only child-process environment values `AGY_ACP_ENABLE_GATEWAY_AUTH=1`, `AGY_LLM_GATEWAY_URL`, `AGY_LLM_GATEWAY_API_KEY`, and `AGY_LLM_GATEWAY_WIRE_PROTOCOL`; the driver initializes, explicitly authenticates with `methodId: 'gateway'`, then loads or creates the session and selects its bound model. Secrets must not enter argv, ACP request bodies, logs, or session rows. Critical fail-closed correction: `AgyHostDriver.ensureProviderSession` must not catch every `session/load` failure, clear the ID, and silently call `session/new`; an invalid profile or failed restore must preserve the app history and surface the failure.

## Plan
After profile-bound session/catalog support, add a typed ACP authenticate method and construct a child-only environment from the resolved persisted profile. Order the protocol as initialize, profile-appropriate authentication, session/load for an existing provider session or session/new for a new app session, then set_model. Validate deleted/malformed profiles and missing secrets before launch. Preserve the distinction between plain Close and Force close: both terminate the resident host and retain session binding/history; Force close only bypasses the active lease gate and is not a profile-switch command. Keep agy resident-only; do not add per-run execution.

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-profile-launch-restore.test.ts` exits 0 and asserts the exact initialize/authenticate/load-or-new/set_model order for Google and gateway profiles.
- [ ] `rg -n "AGY_ACP_ENABLE_GATEWAY_AUTH|AGY_LLM_GATEWAY_URL|AGY_LLM_GATEWAY_API_KEY|AGY_LLM_GATEWAY_WIRE_PROTOCOL" server/modules/providers/agy-host-driver.ts server/modules/providers/agy-resident-launch.ts` exits 0 and confirms values are supplied only through the child environment; `rg -n "AGY_LLM_GATEWAY_API_KEY=.*|--api-key|apiKey:[[:space:]]*['\"]" server/modules/providers/agy-host-driver.ts server/modules/providers/agy-resident-launch.ts` exits 1.
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-load-fail-closed.test.ts` exits 0 and proves missing/deleted profiles and `session/load` errors leave the original provider session id and application history intact without issuing `session/new`.
- [ ] `rg -n "session/load|session/new|catch" server/modules/providers/agy-host-driver.ts` exits 0 and the regression test proves a failed load cannot be converted into a fresh native conversation.

## DoD
Fake ACP tests prove protocol order, secret-safe launch construction, profile-specific authentication, bound model selection, and fail-closed restore under missing profile, missing credential, unknown model, and load failure. Real-process lifecycle tests show plain Close and Force close both stop the resident process while preserving the same application-session binding and history; the implementation remains resident-only.

## Touches
- server/modules/providers/agy-acp-client.ts
- server/modules/providers/agy-host-driver.ts
- server/modules/providers/agy-resident-launch.ts
- server/modules/providers/agy.module.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-profile-launch-restore.test.ts (new)
- server/modules/providers/tests/agy-profile-load-fail-closed.test.ts (new)
- server/modules/providers/tests/helpers/fake-agy-executable.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- tasks/gap-agy-gateway-acp-binding.md