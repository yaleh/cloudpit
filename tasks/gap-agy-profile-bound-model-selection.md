---
id: gap-agy-profile-bound-model-selection
title: Bind agy model offers and sessions to service profiles
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-service-profile-settings
---
## Proposal
Expose the Google Official catalog and each configured gateway profile's discovered catalog as distinct agy model offers. Identical model IDs from different services remain separate offers because their profile binding differs. Gateway models must be discovered and validated through the profile's ACP catalog, never entered as freeform picker strings. Persist the selected profile and model on newly created application sessions so subsequent restore is deterministic. Do not reuse Codex-specific `model_provider_id` or `codexProviderId` without a deliberate generalized binding contract, and do not merely flip `supportsCustomModels` without defining catalog semantics.

## Plan
Build on named service profiles from the prerequisite task. Introduce explicit agy catalog offer identity and profile-aware model selection, then persist service-profile binding with sessions via a migration and API/session creation changes. Keep same-profile model changes live; make profile rebind a separate explicit operation allowed only after the resident host is closed. Keep binding on the session row so restore never infers a profile from the currently selected UI value.

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-profile-model-catalog.test.ts server/modules/providers/tests/agy-session-profile-binding.test.ts` exits 0 and includes assertions for official and per-gateway offers, duplicate model IDs with distinct profile identity, rejection of a freeform unknown model, persisted binding, and closed-host-only rebind.
- [ ] `rg -n "model_provider_id|codexProviderId|supportsCustomModels" server/modules/providers/agy-profile-model-catalog.ts server/modules/providers/agy-session-profile-binding.ts` exits 1, proving the agy binding is not silently coupled to Codex-specific fields or a capability-only toggle.
- [ ] `rg -n "agy_service_profile|serviceProfileId|profileId" server/modules/providers server/database` exits 0 and the session migration/test demonstrate that a session reload returns the persisted profile binding alongside the selected model.

## DoD
A real session created against each service profile retains its exact catalog offer and profile identity in persistent storage, and restoring it resolves the same binding independently of current settings order. Tests prove duplicate model IDs cannot collapse across providers, unknown offers are rejected, same-profile model switching remains live, and profile changes require an explicit closed-resident rebind operation.

## Touches
- server/modules/providers/agy-profile-model-catalog.ts (new)
- server/modules/providers/agy-session-profile-binding.ts (new)
- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/providers/agy.module.ts
- server/shared/types/provider-launch.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/providers/provider.routes.ts
- server/modules/database/migrations.ts
- src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx
- src/modules/chat-session/hooks/useChatProviderState.ts
- server/modules/providers/tests/agy-profile-model-catalog.test.ts (new)
- server/modules/providers/tests/agy-session-profile-binding.test.ts (new)
- tasks/gap-agy-profile-bound-model-selection.md