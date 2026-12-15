---
id: gap-architecture-ratchet-lower-stale-pins
title: Lower stale architecture ratchet pins to measured readings
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
  - gap-provider-registration-single-surface
  - gap-provider-owner-scope-discriminated-union
  - gap-provider-artifact-strategy-failure-surface
  - gap-client-hook-state-instrument-visibility
goal_ac: AC-521
---
## Proposal

After GOAL-063 several committed pins are above the measured tree: provider-name branches in the five targeted shared-orchestration files measured 13 to 2, `lineBudget.totalLines` is 314710 against a pinned 314842, and `session-host-manager.service.ts` is 1747 against a pinned 1750. A pin above the measurement is legal but leaves headroom: a later refactor can reintroduce branches or lines without reddening the ratchet.

## Plan

1. Re-measure on the merged tree after the upstream tasks land; do not re-measure a stale worktree.
2. Lower only the entries whose measured value fell, preserving the note as a union of RECORDED CHANGE paragraphs (do not replace the note with a JSON union).
3. Add a freshness criterion that reads the committed baseline and the current measurement and reds when a targeted pin is above its measurement (or outside a declared tolerance), with a synthetic +1 negative control.
4. Keep the ratchet's existing dimensions green; do not touch unrelated entries in the same commit.

## AC
- [ ] `npx tsx --test server/shared/tests/architecture-ratchet-pin-freshness.test.ts` exits 0: every targeted entry's pin equals its measured reading, and a synthetic +1 reds.
- [ ] `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` exits 0 after the re-pin.
- [ ] `npm run typecheck` exits 0.

## DoD
The pins the goal's evidence cites are the measured values, so the next regression reds immediately. The note keeps every recorded change, unrelated entries are untouched, and the full ratchet file stays green.

## Touches
- tasks/gap-architecture-ratchet-lower-stale-pins.md
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/architecture-ratchet.test.ts
- server/shared/tests/architecture-ratchet-pin-freshness.test.ts (new)
- scripts/suite-duration-baseline.tsv
