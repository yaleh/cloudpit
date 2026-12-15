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
- [x] `npx tsx --test server/shared/tests/provider-session-ownership-architecture.test.ts` exits 0 with positive controls for provider-owned behavior and negative controls for provider-ID branching in shared orchestration.
- [x] `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` exits 0 with no new directory/file SCC and every new leaf registered.
- [x] The same architecture contract test compares committed before/after readings and proves a real recursive-size or fan-out reduction without raising architecture ratchet baselines.
- [x] Updated provider guide, handoff/realtime docs, and the indexed PlantUML diagram describe the implementation owners and preserve stable app/native identity; `npm run typecheck` exits 0.

## DoD
The structural acceptance is reproducible from committed source, tests, and ratchet readings; it cannot pass from file movement alone. All targeted architecture/import-cycle checks pass without baseline widening. The provider guide and session identity/realtime documents accurately describe the shipped behavior, with the PlantUML source validated and indexed.

## Evidence

Executed in the isolated worktree `claudecodeui-worktrees/gap-provider-session-ownership-architecture-closeout`
(task branch `task/gap-provider-session-ownership-architecture-closeout`, base develop `7d25e5e49`), commit
`780d83d97`.

- AC1 — `npx tsx --test server/shared/tests/provider-session-ownership-architecture.test.ts` (the LITERAL bare
  command, no `--tsconfig`) → exit 0, 6/6 tests. The parent evaluates only node builtins + relative imports; the
  production readings run in a child spawned with `--tsconfig server/tsconfig.json` and a throwaway
  HOME/DATABASE_PATH (the AC-512 probe shape). Arms:
  (a) provider-owned capability positives: registered provider set = the derived `LLMProvider` union (7);
  launch metadata exists only for agy with both operations; native conversation search only for
  claude/codex/agy with `isSearchableProvider` agreeing; artifact strategies only for dsh/opencode.
  (b) negative control: a synthetic `provider === 'claude' / !== 'codex' / 'agy' ===` text under a shared path
  reads 3 and `compare()` reds it as a branch outside the census, while the same text under
  `providers/list/agy/**` reads 0 (provider-owned exemption).
  (c) identity: the real `createChatRunRegistry` writer/registry forwards `text` then `complete` with
  `sessionId` = the app id, `seq` 1→2, runId, and `actualSessionId` = app id on complete; `nativeIdLeaked=false`;
  a real `ChatSessionWriter` swallows `session_created` (records the native id, forwards 0 frames).
- AC1 ratchet reading — the five shared-orchestration files the goal rewrote measured against the COMMITTED
  `architecture-ratchet.baseline.json` (same `compare`/`measure` imported from the ratchet criterion):
  `provider.routes` 2→1, `resident-launch-options` 1→0, `session-conversations-search` 5→1,
  `session-synchronizer` 3→0, `sessions-watcher` 2→0 (total 13→2); both remaining branches are the explicit
  DSH ownership checks, and `provider-artifact-strategy.ts` (the shared door) reads 0. `compare(...)` violations = 0.
- AC2 — `npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` → exit 0, 16/16. Directory SCCs
  `sccs=[]`; the committed file-SCC baseline is unchanged; no directory was added (the new criterion lives under
  a pruned `tests/` directory), so no manifest/leaf registration was needed.
- AC3 — same contract test, tests `(AC3) the pre-goal tree is derived, not asserted from memory` and
  `(AC3) the session-workspace owner lowers the hooks recursive size…`. The before side is read from the committed
  GOAL-063 activation revision derived by `git log --grep` (`dfe475d51`) and extracted with `git archive`; the
  after side is the worktree. Readings: `src/modules/chat-session/hooks` 6615 → 6160 recursive lines (Δ -455),
  counterpart `src/modules/chat-session/store` 2808 → 3355 (the facts entered the workspace owner, not deleted).
  The committed ratchet still holds: `lineBudget total=314842`, `violations=0` — no baseline was raised or edited.
- AC4 — docs updated: `server/modules/providers/README.md` (seven providers; capability dispatch rule and the
  DSH-only exception; artifact/launch/search strategies; typed descriptor; deferred Git commit-message leak;
  current paths and validation criteria), `docs/architecture/02-realtime-stream.md` (SessionWorkspace owner,
  per-session/per-block stream buckets, hook reduced to UI effects, cross-session bleed no longer a limitation),
  `docs/architecture/03-conversation-handoff.md` (identity rules unchanged + the shipped ownership table,
  disposal coordinator, corrected paths), `docs/architecture/07-provider-session-object-ownership.md` (shipped
  implementation, before/after readings, corrected source map) and `docs/architecture/README.md` (indexed doc 7
  + diagram). `docs/architecture/07-provider-session-object-ownership.puml` validated through the in-repo
  `@yalehwang/plantuml-js` renderer: `checkSyntax → {ok:true, errors:[], warnings:[]}`, parsed as a class diagram
  with 23 entities / 19 relations / 3 packages. `npm run typecheck` → exit 0 (root + server + scripts).
- Supporting gates: `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` → 9/9 exit 0;
  `server-import-cycle-budget.test.ts` → 16/16 exit 0. `scripts/suite-duration-baseline.tsv` gained the new
  criterion's row (coverage 571/634 = 90.06% ≥ 90%). Anti-drift: all changed files are within Touches.

## ADR-007 L_D/L_G

- L_G architecture-ratchet: violations=0 lineBudget=314842 providerNameBranchesTargeted=2 committedPins=13
- L_G provider-session-ownership: preGoalHooksLines=6615 hooksLines=6160 delta=-455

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
- scripts/suite-duration-baseline.tsv
