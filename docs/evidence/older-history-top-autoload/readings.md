# Older-history top autoload release — real-browser readings

- task: `gap-older-history-top-autoload-release`
- date: 2026-12-15
- fixed source: worktree of branch `task/gap-older-history-top-autoload-release`, based on
  `86c0c4580` + this task's diff, served by Vite (current source, private cache) on
  `127.0.0.1:5199` with its `/api` + `/ws` proxy pointed at the live server on `127.0.0.1:3001`
- pre-fix reading: the live server's own served bundle `dist/assets/index-DgDUChdo.js`
  (`dist/index.html` built 2026-12-15 14:16), i.e. the bundle the defect was observed on
- browser: real Chromium via Playwright; viewport 1200×460; one read-only session page per
  reading (a JWT minted locally for the local auth DB, no server restart, no writes)

## Scenario

1. Open the real session and let the first page settle (`barState: page`).
2. Press **Home** on the transcript pane. This is a real input whose default action animates the
   pane up to the loaded window's top; the first automatic older page is asked for on the way up
   (`topAtStart` is the pane offset at that request).
3. Wait until the pane settles at the loaded top and the gesture quiet window (200 ms) has passed.
4. One new **wheel-up** at `scrollTop = 0` — no down-scroll is sent anywhere.
5. Read the next older-page request and the older-history bar's `shown` again.

The arm this exercises: the first page was requested while the Home gesture owned the viewport.
The landing's anchor restore is deliberately skipped over a moving gesture (the jitter fix), so
the viewport stays at `scrollTop = 0` while `topLoadLockRef` is armed at the request offset
(`432`/`223`/`370` below). Before the fix, the lock could only be released by a report whose
`scrollTop` was **above** the armed offset; at the top there is no such report, and the intent
branch rejected every later gesture (`armedAt !== null`). After the fix the landing releases a
hold that did not move the viewport down, and a newer trusted input releases it as a new gesture.

## Ledgers

| reading | session | opened `shown` | first older page | at top after Home | new wheel-up | settled |
| --- | --- | --- | --- | --- | --- | --- |
| `claude` (fixed) | `69763cde-5e99-4a86-8db2-27c28dfc8e43` (claude) | 20 / 224 | `offset=20`, `topAtStart=432`, 200 | `scrollTop=0`, `shown=70`, state `page` | `offset=70`, `topAtStart=0`, 200 | `shown=120`, `scrollTop=564`, state `page`, 1 marker |
| `agy` (fixed) | `ed60867b-3196-4494-b232-e7beec59f2af` (agy) | 23 / 965 | `offset=20`, `topAtStart=223`, 200 | `scrollTop=0`, `shown=77`, state `page` | `offset=70`, `topAtStart=0`, 200 | `shown=130`, `scrollTop=5190`, state `page`, 1 marker |
| `pre-fix-bundle` | `69763cde-5e99-4a86-8db2-27c28dfc8e43` (claude) | 20 / 224 | `offset=20`, `topAtStart=370`, 200 | `scrollTop=0`, `shown=70`, state `page` | **none** | `shown=70` unchanged, `scrollTop=0`, state `page`, 1 marker |

- `claude.json`, `agy.json`, `pre-fix-bundle.json`: full ledgers (every request with `t`, `limit`,
  `offset`, `topAtStart`, `clientHeight`, `scrollHeight`, rows, bar state, `shown`, HTTP `status`;
  opened/at-top/settled geometry; `noDownScrollSent: true`).
- `claude-top-before.png` / `claude-top-after.png`: the pane and bar before and after the new
  wheel-up. Same for `agy-*` and `pre-fix-bundle-*`.

The pre-fix pair is the defect: after the Home gesture the bar still shows `70` and the pane is
still at `scrollTop=0`; a new wheel-up asks for nothing (`nextRequest: []`). The fixed source
answers the same gesture with `offset=70` at `topAtStart=0` and `shown` grows `70 → 120`
(Claude) and `77 → 130` (agy), with no down-scroll.

## Notes

- A continuous multi-wheel scroll from below the band reaches the same release through the
  proximity path before the fix as well (a report below the armed offset is the old release), so
  that path alone does not distinguish the builds. The Home-then-wheel path does: it is the
  "reader stays at the top" the defect describes.
- The mechanical red/green of the behavioural change is pinned without a browser in
  `src/modules/chat/tests/transcriptTopAutoloadRelease.test.tsx`: on the pre-fix source the
  `a new trusted input releases the hold…` and `the top fallback releases a landing that did not
  move down…` cases fail (2 of 5), and both pass with the fix. The e2e case
  `top older-page release…` in `e2e/transcript-prefetch.spec.ts` fails on the pre-fix source at
  "one new wheel-up at the top must issue exactly one older page" and passes with the fix.
- `[data-older-history]` count is exactly 1 in every reading; the key arm after `Load earlier`
  reports zero pane `scrollTop` writes (the jitter fix stays intact).
