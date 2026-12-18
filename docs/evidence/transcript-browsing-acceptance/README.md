# Transcript browsing acceptance — real-browser ledger

- task: `gap-transcript-browsing-acceptance` (GOAL-069 / AC-546)
- date: 2026-12-19
- branch: `task/gap-transcript-browsing-acceptance`
- criterion: `npx playwright test e2e/transcript-browsing-acceptance.spec.ts`
- browser: real Chromium (Playwright 1.63.0), real API server + Vite client, isolated data dir
  (`quay-e2e-*`), shared 1200-turn seed `e2e-transcript-jump` (4800 drawn rows)

## What this spec measures

One spec, four serial scenarios, one ledger per run. The ledger is read from three
independent places and never collapsed:

- **in-page instruments** — every `/messages` fetch (with the loaded-window reading and
  `overflow-anchor` at issue time), every application `scrollTop` write (with its stack), every
  trusted input (monotone sequence), changed-frame samples (`scrollTop`, `scrollHeight`, drawn
  rows, semantic anchor identity/coordinate, status surface);
- **the live DOM** — the semantic anchor (`data-transcript-viewport-id` /
  `data-transcript-anchor-members`), the pane-level status (`[data-older-history-notice]`), the
  in-flow control (`[data-older-history]`), row provenance (`data-row-measured`,
  `data-row-layout-state`), and the unresolved-anchor residual
  (`data-transcript-anchor-residual`);
- **Node-side fingerprints** — sha256 of the client sources served by the run's
  content-addressed client snapshot and of the same files in this checkout (asserted equal), the
  snapshot key, and `/health`.

`run-1.json` / `run-2.json` are two consecutive fresh runs of the same source. `latest.json`
duplicates the last one.

## Build fingerprint (both runs)

| reading | run-1 | run-2 |
| --- | --- | --- |
| git sha | `1d6f96a3b6db5ddd59d730526136c4acec9c16de` | same |
| client snapshot key | `v1:56dcce6a53d0783b` | same |
| served tree == checkout source | `true` (14/14 client files) | `true` |
| digest | `4461f81acb52ab6967721fe52f913a2dd9721f6b3313c192c5259a49ed55071a` | same |
| `/health` | dev bundle, `status: ok` | same |

The client root is the run's content-addressed snapshot
(`…/.gap-transcript-browsing-acceptance-clientroot-cache/56dcce6a53d0783b`), never the stale
`:3001` bundle and never the shared checkout.

## Result

```
run-1  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   2 failed, 2 passed (57.2s)
run-2  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   2 failed, 2 passed (53.4s)
```

The two failures are the same two real product gaps in both runs. **The acceptance is red; the
task is not done.** The passing arms are listed after the gaps.

## Gap 1 — a slow older-page landing loses the reading anchor

- scenario: top-edge paging with the older-page response held **2.2 s** (real `page.route` delay),
  then released; the reader does not touch the pane after the request is issued.
- reading (run-1): request `id=2` issued at `scrollTop=44` with `overflowAnchor:"none"` and
  semantic anchor `e2e-transcript-jump-3585:user:0` at offset **46 px**; the response ended
  2 211 ms later; drawn rows **15 → 52**, `scrollHeight` **1 560 → 6 892**, `scrollTop` stayed
  **44**, and **no application `scrollTop` write** was made after the request. The anchored row
  ended at offset **5 377.53 px** — drift **5 331.53 px**.
- run-2 repeats it: drift **5 248.17 px**, same mechanism (`scrollTop` unchanged, no app write).
- control: the same walk and landing with the response held **1.5 s** passes — drift **0.25 px**,
  and the app's single writer places the pane (five writes from
  `transcriptScrollController.place`). So the boundary is a finite ownership window: once the
  app-owned operation settles to native, the data commit gets **neither** the app's restore
  **nor** browser-native anchoring (the pane was still `overflow-anchor:none` at issue time, and
  the restored `auto` did not compensate the prepend frame).
- attribution: product behaviour in the older-page restore authorization
  (`transcriptRestoreAnchor.placeRestoreAndHold` / `transcriptScrollController`'s
  `isOperationCurrent` gate vs. the app-owned `overflow-anchor` window), not the fixture
  (the request, the commit and the row growth are real and recorded).

## Gap 2 — workspace-tab reactivation restores the loaded-window top, not the reading position

- scenario: scroll to a mid-transcript reading position (trusted wheel), switch the workspace to
  the Shell view and back to Chat (`[data-workspace-tab]`), then read the captured anchor.
- reading (both runs): the app writes `scrollTop = 90` from
  `transcriptRestoreAnchor.restoreReadingAnchorBounded`; the captured row
  `e2e-transcript-jump-3577_0:assistant:0` moves from offset **-76.8 px** to **+3 369.94 px** —
  drift **3 446.74 px**. The pane is now at the top of the loaded window (90 px), with no
  unresolved residual.
- attribution: `WorkspaceMain` applies `display:none` to the Chat view in the same commit that
  flips `isActive` to false. The controller's `useLayoutEffect` therefore runs
  `captureTranscriptSemanticAnchor` on a hidden pane, where every wrapper rect is zero: all
  wrappers satisfy `rect.bottom >= paneTop`, the sort is a tie, and the **first** wrapper (the
  loaded-window top) is captured. The unit test for the integration (`transcriptSemanticAnchorIntegration`)
  flips `isActive` without the `display:none` coupling, so it does not exercise the real app path.
  This is a product gap in the reactivation capture ordering, not the fixture.

## Passing arms (both runs)

- top-edge policy: the older page is requested only at the loaded top (recorded
  `scrollTop ≤ 121`), exactly one page per arrival, and no request from a downward gesture;
- delayed **loading** status: `[data-older-history-notice="loading"]` with
  `source="page"` and `sticky="true"` while the response is held; the success reading after
  landing while the in-flow control is off-pane;
- persistent 5xx: exactly **2** transport attempts, visible `error` + Retry, the last count kept,
  no rows changed; four top-edge wheel reports at the latched cursor issue **no** new attempt;
  the explicit Retry opens exactly **one** new chain and the page lands;
- reload: the session reopens on the same URL with exactly one older-history control, a real
  viewport, no stale loading status and no unresolved residual;
- outline jump / rapid re-targeting: two addresses picked in quick succession issue two window
  reads, the reads are serialised (no overlapping request intervals), the later target is the
  one placed and it stays placed after the superseded read settles.

## AC-218 / AC-219 (scrub) — retired, not re-implemented

AC-218 and AC-219 were marked `superseded`; commit `bd393444c` (2026-10-04) removed the drawn
`TranscriptScrollbar`, the turn rail, the right gutter and the scrub-window loader and restored
the native scrollbar. Their specs are red by design against this tree — running
`npx playwright test e2e/transcript-scrub-smooth.spec.ts -g "AC-218"` fails at
`readTrackBox` on a null `[data-scrollbar-thumb]`. This acceptance therefore records the
shipped mechanism instead: the pane's native scroll surface (`overflow-y: auto`, no
`[data-scrollbar-thumb]` / `[data-scrollbar-track]`, asserted in the outline-jump arm) and the
shared id-addressed window loader's serialised, latest-wins reads. **No second scrub
implementation was added.** The literal AC-218/219 regression clause cannot be satisfied without
re-introducing the retired mechanism.

## Artifacts

| file | what |
| --- | --- |
| `run-1.json`, `run-2.json`, `latest.json` | full per-run ledger (fingerprint, requests, writes/stacks, inputs, frame samples, status, scenarios) |
| `top-edge-settled-1200x460.png`, `top-edge-loading-offscreen-1200x460.png`, `top-edge-takeover-1200x460.png` | the 1.5 s control run: landed, pending status off-pane, takeover |
| `failure-latched-1200x460.png`, `failure-retry-resolved-1200x460.png` | persistent 5xx latch + resolved Retry |
| `reload-reopened-1200x460.png`, `reactivation-restored-1200x460.png` | reload, and the reactivation result (the loaded-window top) |
| `outline-jump-latest-1200x460.png` | the later outline target placed |

## Next actions (blocking this task)

1. File a gap task for **Gap 1**: a delayed older-page commit must restore the captured semantic
   anchor (or keep native anchoring armed through the commit frame). Re-run this acceptance.
2. File a gap task for **Gap 2**: capture the reading anchor before the Chat view is hidden
   (or capture continuously under native ownership), so workspace-tab reactivation holds the
   row. Extend `transcriptSemanticAnchorIntegration` with the `display:none` coupling. Re-run
   this acceptance.
3. Decide AC-218/AC-219's literal clause (`superseded`): the acceptance pins the shipped
   native-scrollbar latest-wins behaviour instead; the retired mechanism must not be restored.
