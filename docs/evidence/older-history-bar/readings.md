# older-history bar — readings

Task: `gap-older-history-bar-unification`. Tree: this worktree, branch
`task/gap-older-history-bar-unification` (cut from `develop`).

## What changed, in one line

The transcript's three older-history surfaces (paginated row, legacy two-link
row, transient 2.5 s blue pill) are one `OlderHistoryBar` fed by one pure
selector, `selectOlderHistory`, over the SessionStore's own readings: state
`loading | page | local | exhausted` on `data-older-history`, one vocabulary
split (`Load earlier` / `Load all` vs `Show earlier` / `Show all`), and
`shown <= total` clamped on every render.

## AC commands and readings

| AC | command | result |
| --- | --- | --- |
| P0 selector state table | `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` | 10 tests passed |
| P0 single control | `grep -rn "data-older-history" src/modules/chat src/modules/chat-session` | production render point is `OlderHistoryBar.tsx` only (the other hits are that component's own doc/test selectors); `grep -rn "data-has-older-page" src e2e` → 0 |
| P0 overlay unification | `grep -rn "loadAllOverlayAutoFade\|showLoadAllOverlay" src` | 0; `LoadAllMessagesOverlay.tsx` deleted, the 2.5 s fade gone with it |
| P1 vocabulary | all 12 `chat.json` declare `showEarlier` / `showAll`; `grep -rn "showingLast\|scrollToLoad" src/modules/chat src/modules/i18n/locales` → 0; `grep -rn "[|] [|]" src/modules/chat` → only the two pre-existing markdown table cells in `src/modules/chat/tools/README.md` (identical on `develop`, untouched here) |
| P2 second window | `grep -rn "visibleMessageCount\|INITIAL_VISIBLE_MESSAGES\|loadEarlierMessages" src` → 0; `grep -rn "slice(-visibleMessageCount)" src` → 0 |
| P2 jump/live/trim regression | `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/chatMessageLocate.test.tsx` | 6 files, 79 tests passed |
| Criterion 2 (page + local) | `npx playwright test e2e/transcript-prefetch.spec.ts -g "one older history control"` | 1 passed |
| Criterion 3 (AC-110 instrument) | `npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"` | 1 passed |
| Criterion 4 (realtime over total) | included in `olderHistoryBar.test.tsx` (355 client rows / 314 persisted) | passed: `shown` clamps to 314, never renders `355 of 314` |
| Final gate: typecheck | `npm run typecheck` | exit 0 (client, server, scripts) |
| Final gate: lint | `npm run lint` | exit 0 (warnings only, none in the changed files) |
| Final gate: ratchet | `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` | 6/6 pass; `ChatMessagesPane.tsx` 880 → 853, no baseline change |
| Final gate: cycle budget | `… --test server/shared/tests/server-import-cycle-budget.test.ts` | 16/16 pass |
| Final gate: prefetch spec | `npx playwright test e2e/transcript-prefetch.spec.ts` | 3 passed |
| Final gate: follow spec | `npx playwright test e2e/transcript-follow.spec.ts` | 6 passed, 1 failed — see below |

### The one red in the final gate is a pre-existing `develop` failure

`a whole row arriving while pinned keeps the pane at the bottom` fails when the
whole `transcript-follow.spec.ts` runs as one file (its first sampled frame is
the 240 px placeholder, so the test's own premise `firstHeight > pane` is not
met), and passes when run alone:

- this tree: `-g "a whole row arriving while pinned"` → 1 passed;
- a throwaway worktree at unmodified `develop` (`48198e7d2`):
  `transcript-follow.spec.ts` → 6 passed, 1 failed with the byte-identical
  reading `firstHeight: 240, firstPlaceholder: null, settledHeight: 1175 vs pane 496`;
  the same test alone → 1 passed.

That test belongs to the already-landed `gap-transcript-follow-whole-row-append-drift`
criterion and is not touched by this task's diff. This task's own criteria on
that file (AC-110's instrument migration) are green, and the failure is
ordering/load-dependent on `develop` too, so it is recorded rather than
weakened.

## Browser evidence (real Chromium against the isolated instance)

- `docs/evidence/older-history-bar/page.png` — `data-older-history="page"`:
  `Showing 20 of 4800 messages · Load earlier messages · Load all messages (4800)`
- `docs/evidence/older-history-bar/local.png` — after `Load all messages`,
  `data-older-history="local"`: `All messages loaded`
  `Showing 100 of 4800 messages · Show earlier messages · Show all messages`

The spec also reads the behaviours the shots cannot:

- `Show earlier messages` issues **zero** `/messages` history requests
  (recorder installed immediately before the press), so `local` widening is
  rows already held;
- `Show all messages` moves the marker to `exhausted` and leaves exactly one
  `[data-older-history]` element with no buttons in it;
- the legacy `Showing last N messages (M total)` row is absent throughout.

## AC-110 e2e reading (migrated instrument)

```
AC-110 readings {"viewport":{"width":1440,"height":6000},"rowsBeforePrepend":20,"rowsAfterPrepend":24,
"scrollHeightBefore":5776,"scrollHeightAfterPrepend":6632,"paneClientHeight":5776,
"restoreWrite":[699],"gapAfterRestorePx":182,"scrollTopAfterRestore":674,"offset0Px":458,
"samples":11,"offsets":[458,…],"scrollTops":[674,…],"gaps":[302,…],"driftPx":0,
"scrollTopRisePx":0,"smallestGapPx":302,"scrollWritesInWindow":[0],"downwardWritesInWindow":0}
```

`readFixture` now reads `[data-older-history]` (state string) instead of the
retired `data-has-older-page` boolean, so the first page reads `page` and the
post-prepend pane reads `exhausted` — a reading that no longer depends on
button copy or locale.

## ADR-007 dark axis

L_G server-import-cycle-budget: cycles=0, files=819, staticFileEdges=3282, unresolvedInternalBudget=17
