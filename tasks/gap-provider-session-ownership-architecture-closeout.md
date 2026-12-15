---
id: gap-provider-session-ownership-architecture-closeout
title: Prove and document provider session ownership boundaries
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-session-disposal-coordinator
  - gap-provider-session-artifact-owner
  - gap-provider-launch-search-owner
  - gap-provider-capability-composition
  - gap-client-session-workspace-owner
goal_ac: AC-514
---
## Proposal
Architecture improvement must be demonstrated at the behavior and package boundaries, not by moving files or raising ratchet baselines. Close the provider/session change by measuring the target ownership surfaces, preserving session identity, and updating the architecture records to match the implementation.

## Plan
Add a focused architecture contract test that verifies the targeted shared orchestration has no new provider-ID branches, the app/native session identity and gateway rewrite contracts remain intact, and provider/session packages remain acyclic. Record before/after recursive lines and fan-out for the packages materially changed. Update the provider guide and handoff/realtime documentation and the provider-session PlantUML diagram to describe the shipped owners. Keep existing ratchets at their current baselines; if unrelated shared-checkout WIP makes an existing ratchet red, report and isolate that red rather than widening the baseline.

## AC
- [ ] `npx tsx --test server/shared/tests/provider-session-ownership-architecture.test.ts` exits 0 with positive controls for provider-owned behavior and negative controls for provider-ID branching in shared orchestration.
- [ ] `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` exits 0 with no new directory/file SCC and every new leaf registered.
- [ ] The same architecture contract test compares committed before/after readings and proves a real recursive-size or fan-out reduction without raising architecture ratchet baselines.
- [ ] Updated provider guide, handoff/realtime docs, and the indexed PlantUML diagram describe the implementation owners and preserve stable app/native identity; `npm run typecheck` exits 0.

## DoD
The structural acceptance is reproducible from committed source, tests, and ratchet readings; it cannot pass from file movement alone. All targeted architecture/import-cycle checks pass without baseline widening. The provider guide and session identity/realtime documents accurately describe the shipped behavior, with the PlantUML source validated and indexed.

## Touches
- tasks/gap-provider-session-ownership-architecture-closeout.md
- server/shared/tests/provider-session-ownership-architecture.test.ts
- server/shared/tests/server-import-cycle-budget.test.ts
- server/modules/providers/README.md
- docs/architecture/02-realtime-stream.md
- docs/architecture/03-conversation-handoff.md
- docs/architecture/07-provider-session-object-ownership.md
- docs/architecture/07-provider-session-object-ownership.puml
- docs/architecture/README.md