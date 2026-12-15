---
id: gap-provider-registration-single-surface
title: Mount provider launch metadata and search on the provider
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-516
---
## Proposal

Doc 07's ProviderAdapter declares optional capability strategies beside the provider implementation. Shipped reality has three different registration mechanisms: artifacts are a real facet (`IProvider.sessionSynchronizer.artifacts`), while launch metadata and conversation search live in frozen shared tables (`resident-launch-options.service.ts` `PROVIDER_LAUNCH_METADATA`, `session-conversations-search.service.ts` `PROVIDER_CONVERSATION_SEARCH`). `buildProviderDescriptor` reads the separate static `PROVIDER_CAPABILITIES` row, so it is a read model rather than the single source, and adding a provider still requires editing the union, the registry and both tables.

## Plan

1. Add optional `launchMetadata?` and `conversationSearch?` facets to `IProvider`. Put the types in `server/shared/types/provider-contract.ts` (the oversize ratchet pins `interfaces.ts`; net lines there must not rise) and re-export them through the existing barrel.
2. Move the agy launch strategy into `server/modules/providers/list/agy/` and the claude/codex/agy search strategies into their provider packages; shared services resolve through `readProviderRegistryPort()`, the same door `provider-artifact-strategy.ts` already uses.
3. Keep `PROVIDER_CAPABILITIES` as the union-keyed compile-time completeness check, but assemble it from the provider-exported rows (or prove equality in a composition test) so a new provider cannot be added in one place and silently missing in another.
4. Preserve explicit absence: an unsupported search provider stays unsearchable, and DSH ownership/authorization checks stay explicit rather than being generalized.
5. Run `server-import-cycle-budget.test.ts` in the same change; the directory graph must stay `sccs=[]`.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-registration-single-surface.test.ts` exits 0: every registered provider's launch/search/artifact/hostDriver facet comes from its own object, and a synthetic shared-table reference is rejected by a source-scan negative control.
- [ ] `npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts` exits 0, proving the existing behaviour is preserved after the move.
- [ ] `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` exits 0 with no new SCC and no new manifest entry.

## DoD
A new provider is one implementation plus one registration. Shared orchestration reads launch metadata and search through the provider object, not a provider-keyed table. The import graph stays acyclic, the existing launch/search contract keeps passing, and `interfaces.ts` does not grow past its pinned line count.

## Touches
- tasks/gap-provider-registration-single-surface.md
- server/shared/types/provider-contract.ts
- server/shared/types/interfaces.ts
- server/modules/providers/provider.registry.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/list/agy/agy-launch-metadata.provider.ts (new)
- server/modules/providers/list/claude/claude-conversation-search.provider.ts (new)
- server/modules/providers/list/codex/codex-conversation-search.provider.ts (new)
- server/modules/providers/list/agy/agy-conversation-search.provider.ts (new)
- server/modules/providers/tests/provider-registration-single-surface.test.ts (new)
- server/modules/providers/tests/provider-launch-search-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
