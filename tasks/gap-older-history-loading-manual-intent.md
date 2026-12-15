---
id: gap-older-history-loading-manual-intent
title: loading 期间保留旧历史手动入口，并合并一次显式点击意图
status: ready
labels:
  - gap
  - ui
parent: null
children: []
extra:
  schema: execution
---
## Proposal

- While `isLoadingMoreMessages` is true the bar renders a spinner and zero buttons (`OlderHistoryBar.tsx:138-148`); the dispatcher also drops a press when a page is in flight (`chatSessionScrollController.ts:172`). A slow auto prefetch (2.5s delay) leaves the user without any manual entry; the previous session transcript already flags this as an open interaction requirement. The automatic prefetch can be in flight exactly when the user reaches the top and wants Load earlier.
- Fix: keep the actions visible in `loading` (disabled with progress), and queue at most one explicit `control` press while a page is in flight; when it settles, run exactly one queued page. Proximity/intent prefetches never queue; cancel the queue on session switch/takeover/error. No request storm.

## Plan

1. Render the bar's actions in `loading` (disabled, spinner/progress) instead of replacing them entirely.
2. Add a one-slot queued control intent in the dispatcher; fire it after the in-flight page settles if `hasMore` and the session/data authorization is current; do not queue proximity.
3. Ensure repeated presses during one load queue at most one; keyboard/pointer disabled state; no focus loss.
4. Tests: unit queue semantics; e2e with a 2.5s delayed older-page route, scroll to top, press while loading, exactly two requests total and count advances by two pages.

## AC

- [x] `npx vitest run src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx` exits 0: press while in flight queues one; settle fires one extra fetch; three presses still queue one; no queue for proximity; session change cancels.
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "loading manual intent"` exits 0: 2.5s delayed route, walk to top, press Load earlier while loading; after both settle exactly two older-page requests and `shown` advances two pages; the bar's action is visible (disabled) during loading.
- [x] No queue after error/exhausted/session switch; `[data-older-history]` single marker; jitter/feedback tests stay green.
- [x] Evidence in `docs/evidence/older-history-loading/`.

## DoD

Real browser delayed-network evidence, commit, typecheck, scoped tests; no page-size/store-protocol change.

## Touches

- tasks/gap-older-history-loading-manual-intent.md (self)
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat-session/scroll/olderPageDispatcher.ts (new)
- src/modules/chat-session/utils/session/history/index.ts
- src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx (new)
- src/modules/chat/tests/olderHistoryBar.test.tsx
- e2e/transcript-prefetch.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- docs/evidence/older-history-loading/ (new)

## Evidence

- AC1: `npx vitest run src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx` → 1 file / 5 tests passed (queue one, serve once, burst is one, proximity never queues, failed landing / exhausted / session switch drop it). Re-run after the package placement fix (2026-12-15): 5/5 passed; `olderHistoryBar.test.tsx` 14/14 passed alongside. Re-run after the second develop merge (2026-12-15, current tree): `olderHistoryLoadingIntent` 5/5, `olderHistoryBar` 15/15, `olderPageRetry` 10/10 — 30/30.
- AC2: `npx playwright test e2e/transcript-prefetch.spec.ts -g "loading manual intent"` → 1 passed. Readings in `docs/evidence/older-history-loading/readings.json`: during the 2.5 s held automatic page the bar is `loading` with both actions drawn and `aria-disabled="true"` (one marker); after both settle exactly two older-page requests (`offset 20` automatic, `offset 70` from the queued press) and `shown` advances 20 → 120 (two 50-row pages). The dispatcher was moved between packages after this capture; the page read, queue and bar surfaces it exercises are unchanged (typecheck + unit re-run below). Re-ran after the second develop merge: 1 passed with the same readings (`requests [offset 20, offset 70]`, `shownBefore 20 → shownAfter 120`, `barState loading`, `ariaDisabled "true"`, `markerCount 1`).
- AC3: the unit cases pin no-queue-after-error, no-queue-after-exhausted and no-queue-after-session-switch; the e2e asserts exactly one `[data-older-history]` surface during and after loading. Jitter/feedback siblings with this change on the current merged tree: `one older history control…` passed, `capsule dark and mobile…` passed, both `older history feedback: Load all…` cases (1200x460 and 390x844) passed, and `older history feedback: an automatic older page surfaces a notice…` passed. Two siblings — `top older-page release…` (jitter) and `older history feedback: an explicit Load earlier…` — red at the shared setup precondition `the Home gesture has to reach the loaded window top`, and both reproduce on the CLEAN develop checkout at the same precondition (A/B run 2026-12-15: develop fails at the same assert, `scrollTop` never reaches <1). They are pre-existing develop reds, not this task's delta; the task-introduced red set is empty. (`AC-216 an upward scroll…` and `short first page…` likewise reproduce their exact failures on the unmodified develop base source, recorded in the evidence README.)
- AC4: `docs/evidence/older-history-loading/` carries `readings.json`, `README.md` and the two real-browser screenshots (`manual-intent-loading.png`, `manual-intent-settled-1200x460.png`, recaptured 2026-12-15).
- Typecheck: `npx tsc --noEmit -p tsconfig.json` exit 0 and `npx tsc --noEmit -p server/tsconfig.json` exit 0. No page-size or store-protocol change (`OLDER_MESSAGES_PAGE_SIZE` and the session store API untouched).
- Merge (2026-12-15): develop meanwhile landed `gap-older-page-retry-and-error-state`, which touches the same bar/state. Resolved as a semantic union: the bar keeps our loading actions drawn (`aria-disabled`) *and* develop's `error` reason + Retry, and `selectOlderHistory` returns both `resting` and `error`. Re-ran after the merge: `loading manual intent` 1 passed, `older-page retry` 1 passed, and the full `src/modules/chat-session` + `src/modules/chat` vitest set → 213 files / 1846 tests passed (1 skipped).
- Architecture ratchet: the feature adds 107 lines to two *grandfathered* hooks files while AC-514's hooks-owner ceiling (`6615 - 400`) had only 2 lines of headroom. The one-slot queue and dispatcher were extracted to `src/modules/chat-session/scroll/olderPageDispatcher.ts` (chatSessionScrollController 307→250; hooks owner 6615→6160), and `lineBudget.totalLines` was re-pinned 314087→314034 with the matching per-file entries (chatSessionController 721→725), preserving the baseline invariant and closing the stale headroom. Second develop merge (2026-12-15): develop independently lowered `transcriptScrollController` 1269→1254, so the union re-pins `totalLines` 314087→314019 (chatSessionController 721→725, chatSessionScrollController 307→250, transcriptScrollController 1269→1254); `architecture-ratchet-pin-freshness` + `architecture-ratchet` + `provider-session-ownership-architecture` now pass 19/19; `lineBudget total=314019 pinned=314019`, grandfathered sum = pin.
- Package placement (2026-12-15, fixes the fan-in suite red): the dispatcher was first extracted into `utils/session/history/`, where its type-only imports of `hooks/useSessionStore` and the `scroll/` viewport types closed a 5-directory SCC (`hooks` → `history` → `scroll` → `history`, plus `store`/`utils/session`), reding `shared-domain-boundary.test.ts` and `frontend-import-cycle-budget.test.ts`. It now lives beside the scroll modules it reads: every import it makes already runs `scroll -> history`, and its single store need (`getSessionSlot(id).hasMore`) is declared structurally as `OlderPageSessionStore` instead of importing the store type, so no `scroll -> store` package edge is added. Re-measured with the shipped scanner on the current merged tree: `scope=src files=970 edges=3509 cycles=0 maxScc=1`; both cycle criteria pass 22/22 (`shared-domain-boundary` + `frontend-import-cycle-budget`, re-run after the second develop merge), and the three architecture-ratchet criteria pass 19/19.

该轴仍暗,理由: 本任务是交互行为修复，未移动 package/layer 边界，无 L_D/L_G 可读。

## Blocker

**2026-12-15T12:12:56.790Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/shared/tests/architecture-ratchet.baseline.json
CONFLICT (content): Merge conflict in server/shared/tests/architecture-ratchet.baseline.json
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：cf7df6e5-2456-4551-b847-b30c35ba96fe
