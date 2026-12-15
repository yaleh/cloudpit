---
id: gap-provider-launch-search-owner
title: Encapsulate provider launch metadata and search
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-511
---
## Proposal
Agy launch/profile binding and provider-specific conversation-search parsing are selected by provider-name branches in shared orchestration. Model each variation as a registered provider capability, leaving the route/search service to validate common input, authorize the session, and aggregate results. DSH/owner security rules are not part of this migration and must remain intact.

<!-- dedup-ref --> Separate from gap-session-disposal-coordinator: both touch provider.routes.ts, but disposal unifies shutdown policy while this task moves profile/launch metadata and transcript parsing behind capabilities; their state invariants and contract tests are distinct.

## Plan
Declare an optional launch-metadata capability for providers that require profile/session binding and a conversation-search capability for providers with native transcript parsers. Move Agy-specific writes and Claude/Codex/Agy parser selection behind those implementations. Keep unsupported providers explicit and fail closed. Do not move Git commit-message provider dispatch in this task; it is a separate integration boundary unless a follow-up proves it belongs to this capability family.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts` exits 0 and proves Agy profile metadata persists through its capability, native parsers resolve by registered capability, and unsupported search providers are explicit.
- [ ] The focused tests include positive and negative controls for profile binding and provider parser selection; a shared caller does not branch on provider ID for these behaviors.
- [ ] `npm run typecheck` exits 0 and existing session creation/auth behavior remains unchanged.

## DoD
Agy launch/profile binding and provider-specific conversation search are implemented by provider-owned strategies selected through the registry. The shared route/search orchestration no longer chooses these behaviors by provider ID, and focused positive/negative tests pass without weakening authorization.

## Touches
- tasks/gap-provider-launch-search-owner.md
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/tests/provider-launch-search-owner.test.ts