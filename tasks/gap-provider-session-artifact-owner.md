---
id: gap-provider-session-artifact-owner
title: Move provider session artifacts behind strategies
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-510
---
## Proposal
The shared session synchronizer and watcher still decide provider-specific roots, ownership scope, and artifact file matching. Put those decisions behind registered provider-owned session-artifact strategies. The shared owner keeps scheduling, common persistence, and metrics; provider strategies choose what to scan and how to interpret artifacts. DSH owner scoping remains an explicit authorization boundary.

## Plan
Add or extend the artifact strategy contract through the established provider composition. Move DSH owner-scoped roots/indexing and OpenCode database-file matching out of shared provider-ID branches. Preserve existing provider transcript schemas and the common upsert/prune behavior. Add positive controls for each supported artifact family and negative controls proving another owner cannot see DSH sessions and unsupported artifacts are ignored.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 with provider strategy selection, DSH owner-scope positive/negative controls, and OpenCode database versus JSONL matching coverage.
- [ ] `npx tsx --test server/modules/providers/tests/session-synchronizer-coalescing.test.ts` exits 0 and preserves shared scan coalescing/pruning behavior after the provider decision moves.
- [ ] `npm run typecheck` exits 0 with all cross-module imports routed through existing barrels and the provider package graph acyclic.

## DoD
A real synchronization and watcher run obtains artifact roots, ownership scope, and file matching from the registered provider strategy; shared orchestration contains no new provider-ID branch. DSH authorization negative controls and OpenCode matching tests pass, and common indexing/coalescing behavior remains covered.

## Touches
- tasks/gap-provider-session-artifact-owner.md
- server/modules/providers/services/sessions/session-synchronizer.service.ts
- server/modules/providers/services/sessions/sessions-watcher.service.ts
- server/modules/providers/list/dsh/sessions/session-synchronizer.ts
- server/modules/providers/list/opencode/opencode-session-synchronizer.provider.ts
- server/modules/providers/tests/provider-session-artifact-owner.test.ts
- server/modules/providers/tests/session-synchronizer-coalescing.test.ts