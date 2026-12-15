---
id: gap-provider-artifact-strategy-failure-surface
title: Separate artifact strategy absence from failure
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-519
---
## Proposal

`listProviderArtifactWatchRoots` (`provider-artifact-strategy.ts`) wraps the whole `listScopes()` loop in one `try/catch` and returns whatever roots were collected. A strategy that throws therefore reads as "this provider has no roots": DSH owner roots silently disappear from the watcher, no error is recorded, and sessions stop being indexed. The comment says absence is not an error, but the catch also swallows a real failure.

## Plan

1. Give the registry port a discriminable "not installed" state (or an `isInstalled()` read) and tolerate only that case; any other strategy error propagates or is recorded.
2. If the watcher's boot path must tolerate partial failure, return `{ roots, failures }` and log the failures rather than returning an empty array. Do not let `[]` mean both "no strategy" and "the strategy failed".
3. Add a throwing-strategy negative control and keep the not-installed positive control (the watcher still gets its declared process roots).

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-artifact-strategy-failure.test.ts` exits 0: a throwing `listScopes` is reported or propagated, not read as an empty root set; the not-installed case still returns the process default root.
- [ ] `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` exits 0 after the change.
- [ ] `npm run typecheck` exits 0.

## DoD
A failing provider strategy is distinguishable from a provider that declares none, and a DSH owner root cannot vanish silently. The watcher's declared-root path and the synchronizer's coalescing behaviour keep passing.

## Touches
- tasks/gap-provider-artifact-strategy-failure-surface.md
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/services/sessions/sessions-watcher.service.ts
- server/shared/ports/provider-registry.port.ts
- server/modules/providers/tests/provider-artifact-strategy-failure.test.ts (new)
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
