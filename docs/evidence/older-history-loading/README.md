# Older-history loading manual intent — real-browser readings

- task: `gap-older-history-loading-manual-intent`
- date: 2026-12-15
- source: this task's worktree (`task/gap-older-history-loading-manual-intent`), served by the real
  Playwright stack (isolated data dir, real API server + Vite client)
- browser: real Chromium, viewport 1200×460, real wheel gestures
- criterion: `npx playwright test e2e/transcript-prefetch.spec.ts -g "loading manual intent"`

## Scenario

1. Open the seeded `e2e-transcript-jump` conversation. The first screen opens **outside** the
   two-screen prefetch band (`scrollTop 1627 > 2 × 236`).
2. Install a `page.route` that holds every **older** page request (`offset > 0`) for **2.5 s**; the
   already-read first page is not delayed.
3. Walk up with real wheel gestures. Entering the band issues the automatic older page; the route
   holds it, so the bar's `loading` state is a real 2.5 s window.
4. Read the bar while the automatic page is in flight, then press **Load earlier messages**.
5. Wait for both pages to land and read the requests and the bar's `shown`.

## Reading

| point | bar state | action | shown | older-page requests |
| --- | --- | --- | --- | --- |
| before the walk | `page` | enabled | 20 | — |
| automatic page in flight (route held 2.5 s) | `loading` | visible, `aria-disabled="true"`, 2 buttons, 1 marker | 20 | `offset=20`, asked at `scrollTop 444` |
| after both settle | `page` | enabled | 120 | `offset=20` then `offset=70` (the queued press, asked at `scrollTop 0`) |

- Exactly **two** older-page requests: one automatic proximity prefetch plus one queued explicit press.
  Three presses in the unit arm are still one queued page.
- `shown` advances by two pages (`20 → 120`, page size 50): the queued page really landed.
- Exactly one `[data-older-history]` marker before, during and after loading.
- `manual-intent-loading.png` is the bar during the held automatic page: the spinner, the two
  actions and the count are all drawn; the actions are announced disabled but still pressable, which
  is what lets the press be queued instead of swallowed.
- `manual-intent-settled-1200x460.png` is the settled `page` state after both pages.

The queue itself is pinned without a browser in
`src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx` (5 cases): one queued press served once,
proximity/intent never queue, a burst of three presses is one page, and the queue is dropped on a
failed read, an exhausted landing, and a session switch.

## Notes

- `e2e/transcript-prefetch.spec.ts`'s `AC-216 an upward scroll…` and `short first page…` cases are
  red on the unmodified `develop` base source as well: both were run in this worktree with this
  task's four source files temporarily restored to `HEAD`, and reproduced their exact same failures
  (`drift 294.71875px`; `scrollHeight 4646 > clientHeight 3976`). They are pre-existing develop reds,
  not caused by this change.
- The jitter/feedback siblings stay green with this change: `top older-page release…`,
  `one older history control…`, `capsule dark and mobile…` and all four `older history feedback…`
  cases were each run and passed.
