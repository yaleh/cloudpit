---
id: gap-provider-capability-composition
title: Compose provider capabilities from one descriptor
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-512
---
## Proposal
Provider implementations are assembled by providerRegistry while runtime capabilities are also described in PROVIDER_CAPABILITIES. This duplicates the provider contract and leaves composition dependencies implicit, including a Codex host driver that captures the process-wide host manager. Make provider registration the single typed composition descriptor and inject host lifecycle dependencies at the composition root.

## Plan
Define a typed provider descriptor in an existing providers module boundary and register implementations plus optional capabilities together. Resolve runtime and host support from this descriptor rather than recombining provider-name, capability-table, and driver-shape checks at call sites. Inject the host manager/sink into driver construction from session-hosts-wiring. Validate every registered provider's declared capabilities against its mounted facets, retain debug-provider behavior, and keep the package graph acyclic.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-descriptor-consistency.test.ts` exits 0 for every registered provider, including optional host-driver absence and debug composition.
- [ ] `npx tsx --test server/modules/providers/tests/provider-runtime.service.test.ts` exits 0 and preserves resident-driver versus per-run execution selection.
- [ ] The composition test proves host dependencies are injected at the composition root rather than captured as process-wide singleton state; `npm run typecheck` exits 0.

## DoD
Provider registration is the single typed source of provider behavior/capability composition, runtime dispatch consumes it, and host-driver dependencies are explicit composition inputs. Existing debug and product provider resolution tests pass and no import cycle or new provider-ID branch is introduced.

## Touches
- tasks/gap-provider-capability-composition.md
- server/modules/providers/provider.registry.ts
- server/shared/types/provider-contract.ts
- server/modules/providers/index.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/session-hosts-wiring.ts
- server/modules/providers/list/codex/codex.provider.ts
- server/modules/providers/tests/provider-descriptor-consistency.test.ts
- server/modules/providers/tests/provider-runtime.service.test.ts