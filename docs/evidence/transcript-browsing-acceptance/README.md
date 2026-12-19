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
duplicates the last one. No `skip`/`retry` is used, and the two deliberate failure/delay arms
record their own injection.

## Build fingerprint (both runs)

| reading | run-1 | run-2 |
| --- | --- | --- |
| git sha | `bdeaa08ffb6797cb671daf72119f6262cfafbd2b` | same |
| client snapshot key | `v1:de3477d1452b53a4` | same |
| served tree == checkout source | `true` (14/14 client files) | `true` |
| digest | `da6fac8958c969aadda1e5e3a2d95c4f33f56c7abe1c25c72e32b4afff784c5a` | same |
| `/health` | `200`, dev bundle | same |

The only dirty paths are this evidence directory's own artifacts (the run writes them); no
source file is dirty. The client root is the run's content-addressed snapshot
(`…/.gap-transcript-browsing-acceptance-clientroot-cache/de3477d1452b53a4`), never the stale
`:3001` bundle and never the shared checkout.

## Result

```
run-1  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   4 passed (1.6m)
run-2  npx playwright test e2e/transcript-browsing-acceptance.spec.ts   4 passed (1.6m)
```

Both runs record the same key invariants: top-edge request, offscreen loading/success status,
failure latch + one bounded Retry chain, anchor coordinate, takeover no-write, reload, and
scrub latest-wins. The two product gaps the first round attributed are now closed by
`af999f3b3` (below); the earlier red runs (`2 failed, 2 passed`) are superseded. The fixes were
restated without growing the 1238-line pinned file in `bdeaa08ff` (same behaviour: prepend
drift 0.25 px, reactivation drift 0), and both fresh runs above re-recorded on that tree.

## Fixes (commit `af999f3b3`, `src/modules/chat-session/scroll/transcriptScrollController.ts`)

### Gap 1 — a delayed older-page landing lost the reading anchor

- **Root cause:** an automatic (top-edge) older-page read captures a viewport operation, but the
  correction window settled that operation to native after ~3 stable frames. A response held
  longer than that window left the prepend commit with **neither** the app restore (the
  operation was stale) **nor** native anchoring (a re-keyed window is not compensated by the
  browser), so the anchored row drifted by the whole prepend height.
- **Fix:** while a page read is in flight, the transient older-page operation keeps its anchor
  authority (the correction window does not settle to native). The commit that lands the page
  places the captured row through the single writer and then settles to native as usual.
- **Reading (both runs):** request `id=2` issued at `scrollTop=44` with `overflowAnchor:"none"`
  and anchor `e2e-transcript-jump-3585:user:0` at offset **46**; response held **2 200 ms**;
  drawn rows **15 → 52**; five app writes from `transcriptScrollController.place`
  (`4868.75 → 4424.75 → 4125.75 → 3975.75 → 3971.75`); final drift **0.25 px** (was
  **5 248.17 px**). A later ordinary layout growth writes nothing and holds at drift **0**.

### Gap 2 — workspace-tab reactivation restored the loaded-window top

- **Root cause:** `WorkspaceMain` applies `display:none` to the Chat view in the same commit
  that flips `isActive` false. The controller's leave-time capture therefore ran on a hidden
  pane, where every wrapper rect is zero: all wrappers tie-sort, the **first** (loaded-window
  top) is captured, and re-activation restored that row.
- **Fix:** the controller records the reading anchor on every gesture-driven scroll report while
  the pane has layout, and skips the leave-time capture when the pane is already hidden. The
  anchor captured while visible survives, so re-activation restores the reader's row.
- **Reading (both runs):** captured anchor `e2e-transcript-jump-3577_0:assistant:0` at offset
  **-76.72** before the switch resolves at **-76.72** after (`scrollTop` 3242, run-2),
  drift **0 px** (was **3 446.74 px**); no unresolved residual.
- **Pinned tests:** `transcriptSemanticAnchorIntegration.test.ts` — *keeps the anchor captured
  while visible when the Chat view is hidden in the same commit* and *keeps the older-page
  operation authoritative while its read is in flight* (15/15 in the file).

## Passing arms (both runs)

- top-edge policy: the older page is requested only at the loaded top (recorded
  `scrollTop=44 ≤ 121`), exactly one page per arrival, and no request from a downward gesture;
- delayed **loading** status: `[data-older-history-notice="loading"]` with `source="page"` and
  `sticky="true"` while the response is held; the success reading after landing while the
  in-flow control is off-pane;
- persistent 5xx: exactly **2** transport attempts, visible `error` + Retry, the last count
  kept, no rows changed; four top-edge wheel reports at the latched cursor issue **no** new
  attempt; the explicit Retry opens exactly **one** new chain and the page lands;
- reload: the session reopens on the same URL with exactly one older-history control, a real
  viewport, no stale loading status and no unresolved residual;
- input takeover during a pending restore: the reader's row holds at drift **0.5 px**, **no app
  pane write** after the takeover gesture, and the older page still commits its data;
- outline jump / rapid re-targeting: two addresses picked in quick succession issue two window
  reads, the reads are serialised (no overlapping request intervals), the later target is the
  one placed and it stays placed after the superseded read settles (the latest-wins arm).

## AC-218 / AC-219 (scrub) — retired, not re-implemented

AC-218 and AC-219 were marked `superseded`; commit `bd393444c` (2026-10-04) removed the drawn
`TranscriptScrollbar`, the turn rail, the right gutter and the scrub-window loader and restored
the native scrollbar. Their specs are red by design against this tree — running
`npx playwright test e2e/transcript-scrub-smooth.spec.ts -g "AC-218"` fails at
`readTrackBox` on a null `[data-scrollbar-thumb]`. This acceptance therefore records the
shipped mechanism instead: the pane's native scroll surface (`overflow-y: auto`, no
`[data-scrollbar-thumb]` / `[data-scrollbar-track]`, asserted in the outline-jump arm) and the
shared id-addressed window loader's serialised, latest-wins reads. **No second scrub
implementation was added.** The literal AC-218/219 regression clause cannot be satisfied
without re-introducing the retired mechanism, so the reworded criterion records the shipped
behaviour.

## Artifacts

| file | what |
| --- | --- |
| `run-1.json`, `run-2.json`, `latest.json` | full per-run ledger (fingerprint, requests, writes/stacks, inputs, frame samples, status, scenarios) |
| `top-edge-settled-1200x460.png`, `top-edge-loading-offscreen-1200x460.png`, `top-edge-takeover-1200x460.png` | the delayed landing: landed, pending status off-pane, takeover |
| `failure-latched-1200x460.png`, `failure-retry-resolved-1200x460.png` | persistent 5xx latch + resolved Retry |
| `reload-reopened-1200x460.png`, `reactivation-restored-1200x460.png` | reload, and the reactivation result (the reader's row) |
| `outline-jump-latest-1200x460.png` | the later outline target placed |

## Gate deadline and run isolation (`gap-ac546-criterion-run-budget-under-gate-deadline`, 2026-12-19)

The criterion's deadline is resolved by `resolveAcceptanceTimeout(recordTimeoutMs)` in the
shipped gate: the record's `timeoutMs` first, then `QUAY_ACCEPTANCE_TIMEOUT_MS`, then the
60 000 ms default. AC-546 carried no `timeoutMs`, so every goal-gate round killed the run at
60 s while the four scenarios need **99.7–103.6 s** of wall clock (measured below) — the gate
could not write a pass or a product verdict, only
`not-evaluated (timeout): acceptance timed out after 60000ms (killed)`. The record now
declares `timeoutMs: 240000` (≥ 2× the measured maximum; the spec's own watchdog budget is
240 s, so the two clocks now agree). The gate event and its `treeSha` are recorded in the
task's Evidence section.

Run isolation (the second half of the same defect): each invocation writes its **own**
`<label>.json` and its own `<label>-<screenshot>.png` set. The label comes from
`ACCEPTANCE_RUN_LABEL`, otherwise `run-<UTC stamp>-<pid>`, so no two runs share a mutable
path. Only a run that recorded **all four scenarios** may atomically promote `latest.json`
(temp file + `renameSync`); an early-stage crash (module load / seed / `beforeAll`
fingerprint) writes `<label>.failed.json` carrying its `stage` and leaves the last complete
ledger untouched. The promotion rule lives in the pure `planEvidenceWrite`
(`e2e/support/transcriptEvidencePromotion.ts`) and is self-checked inside the criterion's
`afterAll` (complete ⇒ promotable, incomplete ⇒ `.failed.json` and no promotion), so the
control is a reading of every real run rather than prose.

- `ACCEPTANCE_EVIDENCE_DIR` redirects the evidence directory (used by gate/CI runs that must
  not dirty the checkout); the repository's own recorded runs below use the default path.
- Old-vs-new record shape: the earlier task's `run-1.json` / `run-2.json` /
  `latest.json` and the unlabelled PNGs above remain as the record of that tree; the new
  runs are `run-a.json` / `run-b.json` (both complete, four scenarios,
  `servedEqualsCheckout=true`), `latest.json` = the later complete run (`run-b`), and
  `run-early-crash.failed.json` = the injected early-stage control (`stage: "fingerprint"`,
  no scenarios, `latest.json` untouched by construction).

Measured on this worktree (2026-12-19, `/usr/bin/time -v`):

| run | command | rc | result | wall clock | served == checkout |
| --- | --- | --- | --- | --- | --- |
| `run-a` | `npx playwright test e2e/transcript-browsing-acceptance.spec.ts` | 0 | `4 passed (1.7m)` | 103.57 s | `true` |
| `run-b` | same | 0 | `4 passed (1.6m)` | 99.68 s | `true` |

Both are below 75 % of the declared 240 000 ms deadline (180 000 ms).
