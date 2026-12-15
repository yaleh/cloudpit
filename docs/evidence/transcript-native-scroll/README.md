# Native-first transcript scrolling — evidence

Task: `gap-transcript-native-scroll-default`.

The invariant this task moves to: ordinary reading and ordinary row re-measurement
are the browser's own scroll anchoring; the application writes `scrollTop` only
while an explicit operation (first-open settle, older-page prepend/restore, Load
Earlier/All, jump/search, explicit bottom/End, tail follow) owns the viewport, and
it restores the prior inline `overflow-anchor` once that operation settles.

## Sub-item A — native mode no longer writes on ordinary scroll / resize

Real Chromium, isolated e2e data directory, seeded session `e2e-transcript-follow`
loaded to `exhausted 24 / 24` (`Load all` + `Show all`), then scrolled into the
middle (real wheel to `scrollTop 2974`) and read with `PageDown` / `ArrowDown`.
A row above the viewport was then re-measured by 240 px (two rows really changed
height: 210→24 and 308→254).

Readings (`follow-session-native-scroll.json`, same directory):

| Reading | Value |
| --- | --- |
| pane `scrollTop` writes during the ordinary scroll | `[]` (0) |
| pane `scrollTop` writes during the row re-measurement | `[]` (0) |
| `pane.style.overflowAnchor` | `""` (native, not `none`) |
| anchor row offset before / after | `-134` / `-134` (drift 0 px) |
| `/messages` requests behind the gesture | `[]` (0) |
| bar state | `exhausted`, shown 24 / total 24 |
| pane geometry (settled) | `scrollTop 2974`, `scrollHeight 6720`, `clientHeight 496`, `gap 3250` |
| pane geometry (after resize) | `scrollTop 2734`, `scrollHeight 6480`, `clientHeight 496`, `gap 3250` |

The browser panned `scrollTop` up by exactly the 240 px the rows above lost
(`2974 → 2734`) and the anchor row stayed at `-134`; the application wrote
nothing. Screenshot: `follow-session-native-scroll.png`.

### Live-session reference

The defect was filed from live session `2b19a650-a90a-4240-9b86-f4795a83acc9`
(`Load all` + `Show all`, bar `exhausted 183/183`): ~11 application `scrollTop`
writes over 30 s of ordinary scrolling, `overflow-anchor: none` throughout, and
the write stack `writeScrollTop ← place() ← ResizeObserver`. That transcript is no
longer present in any local data root (a filename search over
`~/.claude/projects` finds no `2b19a650*`; the id survives only inside session
transcripts that quote the filed task). The seeded `e2e-transcript-follow`
transcript above is the reproducible stand-in — it exercises the same mechanism
(fully loaded transcript, ordinary mid-scroll, a real row re-measurement above the
viewport) with the run seeding its own data.

### Unit-level mechanism

`src/modules/chat/tests/transcriptNativeScroll.test.tsx`:

- `leaves an ordinary gesture and an ordinary row re-measurement to native anchoring`
  — a real wheel plus a real `scroll` report writes nothing; `overflow-anchor` is
  not `none`; the pane offset stays where the gesture and browser pan put it.
- `takes the pane back for a captured reading position, then hands it to native anchoring`
  — an explicit `prefetch` operation owns the pane (one write, `4900`), then the
  settle restores native anchoring.
- `does not write the bottom when a settled operation is followed by ordinary growth`
  — once settled, later growth costs no write.

## Sub-item B — LazyMessageRow measurement latch

`LazyMessageRow` keeps its `ResizeObserver` bound to the mounted subtree after
layout confirmation; a real height change updates the recorded height, so a later
unmount stands the placeholder in at the height the content really rendered at
instead of a stale one.

`src/modules/chat/tests/transcriptNativeScroll.test.tsx`:

- `keeps the placeholder latch on the real height after confirmation` — confirmed
  at 240 px, the real layout changes to 180 px in place; unmounting shows a 180 px
  placeholder (not 240), and re-entry holds 180 until the remounted subtree
  confirms, then releases.
- `sizes a collapsed work segment placeholder by the height it really rendered at`
  — a collapsed segment rendered at 35 px unmounts to a 35 px placeholder, not the
  71 px estimate.

## Reproduce

```bash
npx vitest run src/modules/chat/tests/transcriptNativeScroll.test.tsx \
  src/modules/chat/tests/lazyMessageRow.test.tsx
npx playwright test e2e/transcript-follow.spec.ts -g native-first
```
