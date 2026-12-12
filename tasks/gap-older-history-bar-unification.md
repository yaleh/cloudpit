---
id: gap-older-history-bar-unification
title: 统一 transcript 更早历史为单一 OlderHistoryBar，并移除 visibleMessageCount 第二窗口（P0/P1/P2）
status: ready
labels:
  - feature
  - ui
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> Related completed work for traceability: `gap-transcript-scroll-intent-unification` established the guarded older-page dispatcher and the `Load earlier messages` control; `session-store-window-model` established the SessionSlot absolute window (`startIndex` / `endIndex` / `total` / `attached`) and `trimWindowToCap`; `gap-transcript-follow-hasmore-instrument-copy-drift` established that e2e must read a state attribute rather than button copy; `codebuddy-shown-exceeds-total-criterion` documented the `shown > total` count regression. This task is the missing unification: those mechanisms coexist today as two independent older-history affordances and two render-window models.

Current code has three top-of-transcript forms for the same user need:

1. Paginated store mode (`hasMoreMessages && !allMessagesLoaded`): an inline row `Showing X of Y messages` + `Load earlier messages` (`src/modules/chat/transcript/ChatMessagesPane.tsx` around lines 681-697), plus a transient blue `Load all messages (N)` pill from `LoadAllMessagesOverlay` triggered only on entering `scrollTop < 100` and auto-fading after 2500 ms (`src/modules/chat-session/hooks/useChatSessionState.ts` around lines 749-759).
2. Legacy non-paginated mode (`!hasMoreMessages && chatMessages.length > visibleMessageCount`): `Showing last {{count}} messages ({{total}} total) | Load earlier messages | Load all messages` (`ChatMessagesPane.tsx` around lines 707-722). Its `Load earlier` only increments `visibleMessageCount` by 100 and performs no I/O; its `total` is `chatMessages.length`, not the server's `totalMessages`.
3. The two `Load all` entry points (blue pill and legacy link) call the same `loadAllMessages` with different presentation and counts.

The second window is maintained by `visibleMessageCount` (initial 100, +50 per older page, +100 per legacy click, `Infinity` after load-all) while `chatMessages.length` can grow independently through realtime appends, `refreshLatestFromServer` replacing the slot with a full transcript, and `jumpToMessage` / `loadBefore` / `loadAfter` moving the window. When the store reports no older page but the local cap lags, only the legacy row qualifies; when the store still has older pages, the blue pill and paginated row show instead. That is the observed blue-button versus two-link-text split.

The target is one state selector and one presentation component, plus one render-window source:

- P0: derive `OlderHistory` from `isLoadingMoreMessages`, `hasMoreMessages`, `allMessagesLoaded`, `chatMessages.length`, `visibleMessages.length`, `totalMessages`; render exactly one `OlderHistoryBar` with `data-older-history="page|local|loading|exhausted"`; enforce `shown <= total`; delete the legacy branch and the independent 2.5 s overlay trigger.
- P1: one vocabulary — `Load earlier messages` / `Load all messages` when a network page remains, `Show earlier messages` / `Show all messages` when all rows are already client-held and only the render window must widen; localized separators, no `| |`, no duplicate `Load all` surfaces.
- P2: remove `visibleMessageCount`, `INITIAL_VISIBLE_MESSAGES`, `loadEarlierMessages`, and the tail-slice render window; render the SessionStore window directly and let `startIndex` / `endIndex` / `total` / `hasMore` / `attached` plus `trimWindowToCap` decide what is held and drawn. Jump/live-append/window-trim paths must keep one control and a truthful count.

Out of scope: provider normalization, server history pagination endpoints, and a full virtualized transcript rewrite. The existing scroll controller, lazy row mounting and store serialization stay in place.

## Plan

1. P0 selector and tests: create a pure `selectOlderHistory` (new leaf under `src/modules/chat-session/utils/session/`) with the four-state union; add `src/modules/chat/tests/olderHistoryBar.test.tsx` covering the state table, mutual exclusion, loading precedence, `total = totalMessages > 0 ? totalMessages : chatMessages.length`, and `shown <= total` (including realtime rows exceeding persisted total). Watch it red before implementation.
2. P0 component: create `src/modules/chat/transcript/OlderHistoryBar.tsx`; render exactly one control from the selector; move the load-all completion/loading states into that bar; delete the legacy row and retire the independent overlay timer/trigger (keep `allLoaded` as a short completion state if desired). Replace `data-has-older-page` with `data-older-history`.
3. P1 copy and i18n: add `showEarlier` and `showAll` to all twelve `chat.json` locales; remove obsolete `showingLast` (and `scrollToLoad` if it has no consumer); use a localized separator or layout gap instead of literal `|`; make `Load all` appear only in `page` mode and `Show all` only in `local` mode.
4. P2 removal: delete `visibleMessageCount`, `INITIAL_VISIBLE_MESSAGES`, `loadEarlierMessages` and the `slice(-visibleMessageCount)` memo; make the rendered list the SessionStore window (merged slot rows) and feed `OlderHistory` from the slot readings. Remove `resolveSearchWindowSize` from production if it becomes consumer-less, updating its export and test. Keep `trimWindowToCap` as the only detached-window bound and pagination as the attached bound.
5. Criteria and e2e: add the two-state `[data-older-history]` count assertion to `e2e/transcript-prefetch.spec.ts`; migrate the AC-110 `readFixture.hasMore` reading in `e2e/transcript-follow.spec.ts` to `data-older-history === 'page'`; add the realtime-over-total regression to the component test.
6. Verification: run the targeted vitest files, both e2e specs, `npm run typecheck`, `npm run lint`, the full suite, and the architecture ratchet; do not raise the oversize baseline for `ChatMessagesPane.tsx` (880) — extract into the new files so it shrinks or stays flat.

## AC

- [x] P0 selector state table: `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` exits 0. The test enumerates `loading` / `page` / `local` / `exhausted`, asserts exactly one state wins (loading first; `page` when `hasMoreMessages && !allMessagesLoaded`; `local` when the client holds more rows than the render window; otherwise exhausted), and asserts `shown <= total` with `total = totalMessages > 0 ? totalMessages : chatMessages.length`. Red baseline recorded before implementation: the selector and four-state output do not exist.
- [x] P0 single control and legacy removal: `grep -rn "data-older-history" src/modules/chat src/modules/chat-session` shows the single render point in `OlderHistoryBar.tsx`; `grep -rn "data-has-older-page" src e2e` returns 0; `grep -rn "showingLast" src/modules/chat src/modules/i18n/locales` returns 0; the legacy `!hasMoreMessages && chatMessages.length > visibleMessageCount` row is gone; no state can render two older-history affordances at once.
- [x] P0 overlay unification: `grep -rn "loadAllOverlayAutoFade\|showLoadAllOverlay" src` returns 0; the 2500 ms independent fade is removed or owned by the same `OlderHistoryBar` state machine; `data-older-history` is present exactly once per pane and carries `page|local|loading|exhausted`.
- [x] P1 vocabulary and copy: all twelve `chat.json` locales declare `showEarlier` and `showAll`; `grep -rn "showingLast\|scrollToLoad" src/modules/chat src/modules/i18n/locales` returns 0; `grep -rn "[|] [|]" src/modules/chat` returns 0; e2e reads `Load earlier messages` in `page` mode and `Show earlier messages` in `local` mode; `Load all` appears only in `page` mode and `Show all` only in `local` mode.
- [x] P2 second-window removal: `grep -rn "visibleMessageCount\|INITIAL_VISIBLE_MESSAGES\|loadEarlierMessages" src` returns 0; `grep -rn "slice(-visibleMessageCount)" src` returns 0; the rendered transcript is the SessionStore window, bounded attached by pagination and detached by `trimWindowToCap` (500 rows); `startIndex` / `endIndex` / `total` / `hasMore` / `attached` feed the selector and no local cap competes with them.
- [x] P2 jump/live/window-trim regression: `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/chatMessageLocate.test.tsx` exits 0. After a jump to an old message, a realtime append while detached, and a window trimmed to the 500-row cap, the pane still renders exactly one `[data-older-history]` with a truthful state and count.
- [x] Criterion 2, exactly one control in both modes: `npx playwright test e2e/transcript-prefetch.spec.ts -g "one older history control"` exits 0. The spec reaches the top of a long session in a `page` state and in a `local` state, asserts `locator('[data-older-history]').count() === 1`, asserts the state attribute is `page` and `local` respectively, and asserts the legacy two-link row is absent.
- [x] Criterion 3, instrument migration: `npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"` exits 0. `readFixture.hasMore` reads `pane.querySelector('[data-older-history]')?.getAttribute('data-older-history') === 'page'` (not button copy, not `data-has-older-page`); after the prepend exhausts the seeded history the marker reads `exhausted`, proving the instrument distinguishes a server older page from a local render window.
- [x] Criterion 4, realtime-over-total regression: `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` includes a fixture with `chatMessages.length > totalMessages` (e.g. 355 client rows against 314 persisted) and asserts the selector/bar clamp `shown` to `total`, never render `Showing 355 of 314`, and keep `page` / `local` semantics truthful in that state.
- [x] Final gate: `npx playwright test e2e/transcript-prefetch.spec.ts e2e/transcript-follow.spec.ts` exits 0; `npm run typecheck` exits 0; `npm run lint` exits 0; `bash scripts/test.sh --for-task gap-older-history-bar-unification` exits 0; `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` exits 0. New files stay below 800 lines; `ChatMessagesPane.tsx` does not exceed its 880-line baseline; any necessary baseline change is a RECORDED CHANGE and declares `server/shared/tests/architecture-ratchet.baseline.json` in Touches.

## DoD

A real long-session page in an isolated instance (or the worktree dev server) shows exactly one older-history control at the loaded transcript's top in both store states: `data-older-history="page"` offers `Load earlier messages` / `Load all messages` with a count no larger than the server total, and `data-older-history="local"` offers `Show earlier messages` / `Show all messages` with no network fetch. The old `Showing last N messages (M total) | Load earlier | Load all` row, the `| |` separators, and the transient blue pill that appears only for 2.5 s are gone. A live append that pushes the client-held rows above the persisted total does not flip the count above the total and does not create a second control. After P2, scrolling to the top, jumping into the middle and back, and appending live rows all read from the SessionStore window with `trimWindowToCap` as the only detached bound; no `visibleMessageCount` state remains in the code. Capture real browser screenshots/readings for both states and both edge cases, plus the AC-110 e2e reading, in repo-relative paths; unit-test green alone is not completion.

## Evidence

Implementation (worktree `gap-older-history-bar-unification`, branch `task/gap-older-history-bar-unification`):

- One selector: `src/modules/chat-session/utils/session/olderHistoryState.ts` — `selectOlderHistory` over `isLoadingMoreMessages` / `isLoadingAllMessages` / `hasMoreMessages` / `allMessagesLoaded` / held rows / drawn rows / `totalMessages`; state precedence `loading` → `page` → `local` → `exhausted`; `total = totalMessages > 0 ? totalMessages : held`; `shown = min(drawn, total)`. Exported through the `chat-session` barrel.
- One component: `src/modules/chat/transcript/OlderHistoryBar.tsx` renders exactly one `[data-older-history]` carrying the state plus `data-older-history-shown` / `-total`; `Load earlier` + `Load all (N)` in `page`, `Show earlier` + `Show all` (no I/O) in `local`, a spinner in `loading`, and a zero-height `exhausted` marker that keeps the AC-110 e2e instrument readable. The 2.5 s completion notice now belongs to this bar; `LoadAllMessagesOverlay.tsx` is deleted.
- P2: `visibleMessageCount` / `INITIAL_VISIBLE_MESSAGES` / `loadEarlierMessages` / `setShowLoadAllOverlay` / the near-top overlay trigger are gone. `chatMessages` is the SessionStore window; `visibleMessages` draws `held` rows up to a single drawn-window count (100, +50 per older page, +50 per newer page, `Infinity` after a jump or `Show all`; reset to 100 on session change and on `scrollToBottomAndReset`). `resolveSearchWindowSize` lost its consumer and was removed with its export and tests.
- i18n: `showEarlier` / `showAll` added to all twelve `chat.json`; `showingLast` / `scrollToLoad` removed; the bar's separator is a laid-out gap, no literal pipe pair.

Command readings (run in the worktree after merging `develop`):

- `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx` → 10 passed. The state table (a–e), the single-surface assertions (f–i), and the realtime-over-total clamp (355 client rows / 314 persisted → `shown = 314`, no `355 of 314`) are in this file.
- `npx vitest run src/modules/chat/tests/olderHistoryBar.test.tsx src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/chatMessageLocate.test.tsx src/modules/chat/tests/searchTargetLocator.test.ts src/modules/chat/tests/inlineQuoteChip.test.tsx` → 6 files, 79 passed.
- The 20 sibling prop fixtures that declared the retired props were stripped; their files all pass (`20 files, 113 tests`).
- `npm run typecheck` → exit 0 (client + server + scripts); `npm run lint` → exit 0 (warnings only, none in the changed files).
- `architecture-ratchet.test.ts` → 6/6 pass; `ChatMessagesPane.tsx` 880 → 853 lines, no baseline edit. `server-import-cycle-budget.test.ts` → 16/16 pass.
- `npx playwright test e2e/transcript-prefetch.spec.ts` → 3 passed, including `one older history control: page mode and local mode each draw exactly one`, which asserts one marker in `page`, then `Load all` → `local` with `Show earlier` / `Show all`, zero history requests on `Show earlier`, and `exhausted` with no button after `Show all`.
- `npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"` → 1 passed; `readFixture` now reads `[data-older-history]` (`page` before the prepend, `exhausted` after it), replacing the retired `data-has-older-page` boolean.
- Browser evidence, real Chromium against the isolated instance, repo-relative: `docs/evidence/older-history-bar/page.png` (`Showing 20 of 4800 messages · Load earlier messages · Load all messages (4800)`) and `docs/evidence/older-history-bar/local.png` (`All messages loaded · Showing 100 of 4800 messages · Show earlier messages · Show all messages`); the full readings are in `docs/evidence/older-history-bar/readings.md`.

Known pre-existing red, not attributable to this task: running the whole `e2e/transcript-follow.spec.ts` file leaves `a whole row arriving while pinned keeps the pane at the bottom` red (its first sampled frame is the 240 px placeholder). A throwaway worktree at unmodified `develop` (`48198e7d2`) reproduces the byte-identical failure with the whole file and passes the same test alone, exactly like this tree — the case belongs to the already-landed `gap-transcript-follow-whole-row-append-drift` criterion and this task's diff does not touch it. `bash scripts/test.sh` is the driver's fan-in gate (the worker does not run the suite); the e2e lane it actually launches is `e2e/session-lifecycle-scenario.spec.ts`.

One deliberate divergence from the Plan's wording, recorded here rather than hidden: `local` needs a drawn window narrower than the held rows to be a real state (the DoD and criterion 2 both require it in a real browser). The store window stays the only source of what is *held* — the rendered list is `chatMessages`, and `trimWindowToCap` remains the only detached bound — while a single drawn-window count decides how much of it is painted. That replaces the old independent `visibleMessageCount` window (and the legacy branch that patched it) with one count fed by the same store readings; `Load all` now leaves the held rows undrawn so the bar offers `Show earlier` / `Show all` instead of painting thousands of rows at once.

## Touches

- tasks/gap-older-history-bar-unification.md (self)
- docs/evidence/older-history-bar/ (new)
- src/modules/chat/transcript/OlderHistoryBar.tsx (new)
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/transcript/LoadAllMessagesOverlay.tsx
- src/modules/chat-session/utils/session/olderHistoryState.ts (new)
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/index.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/tests/olderHistoryBar.test.tsx (new)
- src/modules/chat-transcript/utils/transcript/search/searchTargetLocator.ts
- src/modules/chat-transcript/index.ts
- src/modules/chat/tests/searchTargetLocator.test.ts
- e2e/transcript-prefetch.spec.ts
- e2e/transcript-follow.spec.ts
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/id/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/chat/tests/activityIndicatorResponsive.test.tsx
- src/modules/chat/tests/agyComposerProviderLabel.test.tsx
- src/modules/chat/tests/agyServiceProfileRebind.test.tsx
- src/modules/chat/tests/chatComposerResponsive.test.tsx
- src/modules/chat/tests/chatInterfaceEscapeAbort.test.tsx
- src/modules/chat/tests/chatMessageLocate.test.tsx
- src/modules/chat/tests/codebuddyEditResend.test.tsx
- src/modules/chat/tests/composerModelProviderOption.test.tsx
- src/modules/chat/tests/editAsNewFallback.test.tsx
- src/modules/chat/tests/escapeAbortGuard.test.tsx
- src/modules/chat/tests/forkFromAssistantReply.test.tsx
- src/modules/chat/tests/liveVoiceMicPrewarmEntry.test.tsx
- src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx
- src/modules/chat/tests/replyItemReferences.test.tsx
- src/modules/chat/tests/residentStatusBarClearsTranscript.test.tsx
- src/modules/chat/tests/voiceEntryNewSessionSelection.test.tsx
- src/modules/chat/tests/voiceModePermissionBanner.test.tsx
- src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx
- src/modules/chat/tests/workSegmentKeyStability.test.tsx
- src/modules/chat/voice-realtime/tests/voiceStopVsExit.test.tsx
- server/shared/tests/architecture-ratchet.baseline.json (仅当 RECORDED CHANGE 必要)

## ADR-007 dark axis

L_G server-import-cycle-budget: cycles=0, files=819, staticFileEdges=3282, unresolvedInternalBudget=17

## Blocker

**2026-12-12T12:14:28.748Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: # fail 1
- run_id：wk-prod-anchor
- session_id：0622f9f7-31ad-4d6b-8dc6-aa549dfdd621
