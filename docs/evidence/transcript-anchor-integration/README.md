# Semantic-anchor integration evidence

Task: `gap-transcript-semantic-anchor-integration` (GOAL-069 / AC-545).
Date: 2026-12-19. Branch: `task/gap-transcript-semantic-anchor-integration`.

The audit found two integration gaps in the existing single viewport owner; every
other contract named by AC-545 already held and is pinned by the new focused test
as a positive control (no production rewrite of the capture/restore primitives).

## Gaps fixed

1. **Bounded commit wait for a temporarily absent anchor.**
   `placeRestoreAndHold` used to call `onSettled()` the moment the captured row was
   not in the DOM (a page commit in flight, a lazy remount). It now waits up to
   `UNRESOLVED_ANCHOR_WAIT_FRAMES` commits, re-reading the permanent wrapper each
   frame, and holds the coordinate when the row returns.
2. **Bounded unresolved residual.**
   If the row never returns, the restore records `data-transcript-anchor-residual`
   on the pane (`{kind, identity, framesWaited}`) instead of finishing as if the
   reading position had been restored. A newer trusted input cancels the wait as
   *stale* and records no residual.
3. **Tab re-activation restores the captured anchor.**
   Hidden-tab layout can change without a `scroll` report. On leaving an active
   transcript the controller captures the current semantic anchor; on return, when
   the owner is native (no app operation in charge), a finite bounded correction
   re-resolves that identity and holds its pane-relative coordinate. A real input
   that arrives first takes the pane back. The unchanged-geometry re-entry still
   costs no write (negative control).

Data authorization and viewport authorization remain separate: an older page that
lands in a valid session still commits its rows, while a stale viewport token
(after a later gesture, or another session) can no longer move the pane.

## Focused tests

```
npx vitest run src/modules/chat-session/tests/transcriptSemanticAnchorIntegration.test.ts
  13 passed (13) — prepend, late geometry, same-timestamp identity, WorkSegment
  regroup (identity + coordinate), lazy remount, reactivation (+ negative control),
  session takeover, stale-completion data/viewport split (+ positive control),
  bounded late arrival, bounded residual, stale-vs-unresolved distinction.
```

```
npx vitest run src/modules/chat-session/tests/transcriptViewportTakeover.test.tsx \
  src/modules/chat/tests/transcriptScrollOwnership.test.tsx \
  src/modules/chat/tests/transcriptNativeScroll.test.tsx
  3 files, 55 passed (55)
```

```
npx vitest run src/modules/chat-session/tests src/modules/chat/tests
  179 files, 1489 passed (1489)
```

Typecheck: `npx tsc --noEmit -p tsconfig.json` — clean.

Architecture ratchet: `transcriptScrollController.ts` 1254 → 1238 lines (the new
bounded-restore code lives in `transcriptRestoreAnchor.ts`; the import block is
compact); `lineBudget.totalLines` re-recorded 312746 → 312730. Ratchet and
pin-freshness tests pass.

## Real browser

```
timeout 570 npx playwright test e2e/transcript-follow.spec.ts --grep "AC-110" --reporter=line
  1 passed (20.9s)
```

`AC-110 readings` on this branch:

```
{"viewport":{"width":1440,"height":6000},"rowsBeforePrepend":20,"rowsAfterPrepend":24,
 "scrollHeightBefore":5776,"scrollHeightAfterPrepend":6818,"paneClientHeight":5776,
 "semanticAnchor":{"kind":"message","identity":"e2e-transcript-follow-turn-4:user:0",
   "offsetBeforeResponsePx":90,"offsetAfterPrependPx":90,"residualPx":0},
 "overflowAnchorDuringOwnership":"","compensationScrollRangePx":"186",
 "restoreWrite":[736,1042],"wheelInputsBeforePrepend":1,"gapAfterRestorePx":0,
 "scrollTopAfterRestore":1042,"offset0Px":90,"samples":12,
 "offsets":[90,90,90,90,90,90,90,90,90,90,90,90],
 "scrollTops":[1042,1042,...],"gaps":[120,...],"driftPx":0,"scrollTopRisePx":0,
 "smallestGapPx":120,"scrollWritesInWindow":[0],"downwardWritesInWindow":[],
 "olderPageReads":[{"phase":"before-wheel","status":503,"messages":0},
                    {"phase":"after-wheel","status":200,"messages":4}]}
```

This is a real Chromium run against the seeded transcript: an older page committed
24 rows (valid data) while the user's semantic row stayed at its request-time
pane coordinate (90px) with zero downward app writes. It exercises the same
`placeRestoreAndHold` path changed here.

The full real-browser matrix (delayed/failed reads, offscreen status, reload and
reactivation, anchor/owner/status ledger, residual readback) is AC-546's
`gap-transcript-browsing-acceptance` deliverable, which depends on this task; it
is not duplicated here.

### Pre-existing baseline failure (not introduced here)

The serial `e2e/transcript-follow.spec.ts` case
`first open geometry settle: … re-entry keep their own claims` fails in this
environment at its Load-Earlier leg: `the prepend restore has to keep the anchored
row within 1px (202 → 198)`. A pristine `develop` worktree
(`1f240cf15`, `--detach`) fails the same assertion with the same ~4px drift, so it
is a develop-side/environment failure, not this task's delta. `e2e/transcript-follow.spec.ts`
is unchanged by this task.

## DoD mapping

- One writer: every correction above goes through the controller's `writeScrollTop`.
- No global `overflow-anchor` hack: the native-first policy still restores the
  pane's own inline value after a finite operation.
- No height-delta canonical identity: identity is the projected viewport id or a
  WorkSegment member id resolved through the current member-to-group mapping.
- Residual is bounded and observable: `data-transcript-anchor-residual` carries
  `kind`, `identity`, and `framesWaited` (≤ `UNRESOLVED_ANCHOR_WAIT_FRAMES`).
