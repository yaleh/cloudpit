---
id: gap-older-history-top-autoload-release
title: 顶部自动旧页的 armed lock 按 gesture 释放，不再依赖请求时 scrollTop 门槛
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

- On the rebuilt 3001 bundle (`index-DgDUChdo.js`, 14:16), on sessions 63e62696, 64fd0cab, b37523fe, 100e62c1, 7d30eb84: the first automatic older page loads (`limit=50&offset=20`, 200, 50 rows; `shown` increases, e.g. 20→70, 19→62, 22→78), then no further auto-load happens while the user is at the top; the bar remains `page`.
- On 69763cde: the first auto older-page request is issued at `scrollTop=340` (recorded `topAtStart=340`). Release requires `scrollTop > armedAt=340`; probing down 100/200 produced no request, down 400 released and loaded `offset=70` (shown 70→120), 800→`offset=120` (120→170), 1600→`offset=170` (170→220), 3000→`offset=220` (220→224 exhausted). A new upward wheel gesture at the top is blocked by `source === 'intent' && armedAt !== null`. The user's repeated shallow up/down therefore never auto-loads.
- Root cause: `src/modules/chat-session/hooks/chatSessionScrollController.ts:165-208` arms `topLoadLockRef` at the request-time `scrollTop` and only releases when `scrollTop > armedAt` (`src/modules/chat-session/utils/session/history/sessionMessagePagination.ts:114-125`); the intent branch also rejects any new gesture while armed. The comment in `chatSessionController.ts:115-120` assumes the anchor restore moves the viewport down past the arming position, which does not happen when the user stays at the top. The jitter fix `5ca030bb1` (gesture owns the viewport; no correction hold over input) is working and must not be regressed.
- Fix: release the armed lock per gesture (record the input sequence at arming; a newer trusted input clears it), and add a top fallback release when a page lands and `scrollTop <= armedAt` (no downward movement is possible/needed). Keep the same-gesture one-page guard and in-flight guard; no request storm. Do not change page sizes or the SessionStore pagination protocol.

<!-- dedup-ref --> Related completed work `gap-transcript-scroll-intent-unification`, `gap-older-history-bar-unification`, `gap-transcript-first-open-geometry-settle`, `gap-transcript-follow-hasmore-instrument-copy-drift`; this task covers only the top armed-lock release. `gap-older-history-top-autoload-stall` is superseded and must not be filed.

## Plan

1. Add a top-load arming sequence ref (e.g. `topLoadLockSequenceRef`) set with the gesture input sequence at arm time.
2. In `dispatchOlderPage`, treat a newer trusted input as a new gesture: clear the lock and allow one page; keep hold for the same gesture. Apply to the intent branch; for proximity, release on plan 'release' or a new gesture.
3. Add a fallback release after a successful page when the viewport is at/above the armed position (e.g., on the next gesture or when the restore settles with `scrollTop <= armedAt`), so the top does not need a down-scroll threshold.
4. Keep `isLoadingMoreRef`/`isLoadingMoreMessages` and `gesture.requestedOlderPage` semantics; no page per scroll report.
5. Tests: new dispatcher unit test for same-gesture hold, new-gesture release, proximity release, in-flight guard; e2e on a seeded long session and real `69763cde`/`7d30eb84` with a request ledger recording `topAtStart`, offset, status, shown deltas.
6. Capture evidence in a new `docs/evidence/older-history-top-autoload/` directory.

## AC

- [x] `npx vitest run src/modules/chat/tests/transcriptTopAutoloadRelease.test.tsx` exits 0; cases: same-gesture hold, new-gesture release, proximity release, in-flight guard, no request storm.
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "top older-page release"` exits 0: long session, scroll to top, first auto page, then a new wheel-up gesture at `scrollTop=0` (quiet >200ms) issues a second older-page request and `shown` increases, with no down-scroll.
- [x] Real browser on `69763cde`: after the first auto page, a new up gesture at the top loads the next page; the old down-100/200 probes are no longer required; down/up past the old threshold and the `Load earlier` control still work.
- [x] Regression: after Load earlier, PageDown/PageUp produce 0 app `scrollTop` writes (jitter fix intact); `[data-older-history]` count is exactly 1.
- [x] Evidence: `docs/evidence/older-history-top-autoload/` contains request ledger (`topAtStart`, offset, status, shown) for one Claude and one agy session plus readings/screenshots.

## DoD

Real browser readings on the rebuilt bundle, commit on the task branch, `npm run typecheck`, scoped tests, no page-size/store-protocol change, no regression of AC-216/AC-110; evidence paths in the repo.

## Touches

- tasks/gap-older-history-top-autoload-release.md (self)
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/utils/session/history/sessionMessagePagination.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/scroll/useTranscriptScrollIntentListeners.ts
- src/modules/chat-session/scroll/transcriptScrollController.ts
- src/modules/chat-session/index.ts
- src/modules/chat/tests/transcriptTopAutoloadRelease.test.tsx (new)
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-top-autoload/ (new)

## Evidence

- implementation commit on the task branch: `a02efc2d7 fix(chat-session): release the older-page hold per gesture at the top`.
- AC1: `npx vitest run src/modules/chat/tests/transcriptTopAutoloadRelease.test.tsx` → 5/5 pass (same-gesture hold, new-gesture release, proximity release, in-flight guard, top fallback/no-storm). On the pre-fix source the same file is 2/5 red: "a new trusted input releases the hold even at or above the armed offset" and "the top fallback releases a landing that did not move down, without a request storm".
- AC2: `npx playwright test e2e/transcript-prefetch.spec.ts -g "top older-page release"` → 1 passed. Reading: opened scrollTop=1627/clientHeight=236 outside the band; first older page `offset=20` at `topAtStart=286`; settled at `scrollTop=0`, `shown=70`; one wheel-up after the quiet window → `offset=70` at `topAtStart=0`, `shown` 70→120. On the pre-fix source the same case fails at "one new wheel-up at the top must issue exactly one older page" (0 requests).
- AC3 (real browser, live API + real transcripts; read-only, one page per reading): `claude.json` on 69763cde → first `offset=20` at `topAtStart=432` (200), at top `scrollTop=0`/`shown=70`, one new wheel-up → `offset=70` at `topAtStart=0` (200), settled `shown=120`; `pre-fix-bundle.json` on the same session and gesture (served bundle `index-DgDUChdo.js`, dist 14:16) → `nextRequest: []`, settled still `shown=70`/`scrollTop=0`. Fixed source served from this worktree by Vite on :5199 proxying the live :3001 API (current source, not the stale dist bundle); no down-scroll sent in any reading. The same case's e2e leg presses `Load earlier`, loads exactly one more page, then PageDown/PageUp.
- AC4: the e2e's post-`Load earlier` key arm reports `keyWrites: []` (0 app `scrollTop` writes during PageDown/PageUp) and `[data-older-history]` count 1 in every reading.
- AC5: `docs/evidence/older-history-top-autoload/` has `claude.json`, `agy.json` (ed60867b, first `offset=20` at `topAtStart=223`, at top `shown=77`, new wheel-up `offset=70` at `topAtStart=0`, settled `shown=130`), `pre-fix-bundle.json`, the `*-top-before/after.png` screenshots, and `readings.md`. Every ledger carries `topAtStart`, offset, HTTP status, `shown`, client/scroll heights, rows and bar state.
- Regression readings: `npm run typecheck` green (client+server+scripts); `npm run lint` exit 0; scoped unit files 88/88 green; `architecture-ratchet.test.ts` + `frontend-import-cycle-budget.test.ts` 24/24 green (the hold/sequence change adds no hook slot — `hookStateHeavy` stays 22 — and `transcriptScrollController.ts` stays at its 1269-line baseline). AC-110 e2e passes. AC-216 is red on the base tree in this environment as well (identical `drift 294.71875px` with and without this change), so the drift reading is pre-existing debt, not a regression of this change; the older-history-bar screenshots the spec rewrites were reverted.
- L_G archguard: src_module_cycles=0 src_directory_cycles=0 static_file_edges=2636 (frontend-import-cycle-budget.test.ts green on this tree)
