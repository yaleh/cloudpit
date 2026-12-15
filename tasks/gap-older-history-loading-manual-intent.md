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

- [ ] `npx vitest run src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx` exits 0: press while in flight queues one; settle fires one extra fetch; three presses still queue one; no queue for proximity; session change cancels.
- [ ] `npx playwright test e2e/transcript-prefetch.spec.ts -g "loading manual intent"` exits 0: 2.5s delayed route, walk to top, press Load earlier while loading; after both settle exactly two older-page requests and `shown` advances two pages; the bar's action is visible (disabled) during loading.
- [ ] No queue after error/exhausted/session switch; `[data-older-history]` single marker; jitter/feedback tests stay green.
- [ ] Evidence in `docs/evidence/older-history-loading/`.

## DoD

Real browser delayed-network evidence, commit, typecheck, scoped tests; no page-size/store-protocol change.

## Touches

- tasks/gap-older-history-loading-manual-intent.md (self)
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/tests/olderHistoryLoadingIntent.test.tsx (new)
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-history-loading/ (new)