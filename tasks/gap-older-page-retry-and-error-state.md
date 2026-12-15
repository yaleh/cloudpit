---
id: gap-older-page-retry-and-error-state
title: 旧页/全量读取失败要有有界重试、错误态和手动 Retry，不再静默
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

- Older-page and Load all failures are swallowed: `sessionStore.fetchMore` catches and returns `prependedCount=0` (`sessionStore.ts:443-447`), the controller returns false silently when `prependedCount===0 && hasMore` (`chatSessionController.ts:483-489`), `loadBefore` returns the slot on error but the caller counts a page (`:437-449`, `sessionStore.ts:1023-1026`), and `loadAllMessages` only console.errors (`chatSessionWindowController.ts:172-177`). A 500 injection on the older-page request produced the same page state with no error; a retry after removing the injection succeeded. The bar cannot distinguish success-with-more-pages from failure.
- Fix: transient failures (network, 5xx, 429) get 1 automatic retry (2 attempts total, ~500ms ± jitter); 400/401/403/404, 30s timeout, AbortError from takeover/session switch, and Load all get no automatic retry (Load all/manual retry only); a visible error state + manual Retry (unlimited, resets the auto budget); `prependedCount===0 && hasMore` (shifted twice/overlap) is an error, not a silent return; `loadBefore` failure must not increment drawn. Localize the error copy in 12 locales; keep the current count.

## Plan

1. Classify errors in `sessionHistoryPage`/store; return a failure result rather than swallowing.
2. Add bounded retry/backoff in the controller; manual Retry resets the budget; in-flight disables the button.
3. Add an `error` older-history state/UI with a short reason and Retry; no raw JSON.
4. Fix `loadBefore`/`loadAll` failure accounting; keep `allMessagesLoadedRef` false on failure.
5. Tests: fail-once-then-success, fail-twice, 4xx no retry, timeout no retry, abort no error, zero-progress error, load-all failure; e2e with route 500 twice then retry.

## AC

- [x] `npx vitest run src/modules/chat/tests/olderPageRetry.test.tsx` exits 0: fail-once→2 attempts/no error; fail-twice→error+Retry; 401/404→1 attempt; timeout→1 attempt+error; abort→no error; zero-progress→error; load-all→no auto retry+Retry.
- [x] `npx playwright test e2e/transcript-prefetch.spec.ts -g "older-page retry"` exits 0: inject 500 twice, bar shows an error and Retry, count preserved; unroute and click Retry loads the page and clears the error.
- [x] `prependedCount===0` synthetic shift/overlap shows error+Retry, not a silent page revert; `Load all` 500 shows error+Retry without leaking `allMessagesLoadedRef`.
- [x] 12 locales updated; `[data-older-history]` single marker; previous jitter/feedback tests stay green.
- [x] Evidence in `docs/evidence/older-page-retry/`.

## DoD

Real browser network/ledger evidence, commit, typecheck, scoped tests; no page-size/store-protocol change.

DoD evidence (this run):

- `olderPageRetry.test.tsx` 10/10; related regressions (`olderHistoryBar`, `sessionStoreWindow`, `chatSessionController`, `transcriptScrollOwnership`) 98/98.
- Playwright `-g "older-page retry"`: 1 passed; automaticAttempts=2; shown/total 70/4800 preserved; drawn rows 52→90 after manual Retry.
- `npx tsc --noEmit -p tsconfig.json` exit 0; oxlint on changed files exit 0.
- Evidence: `docs/evidence/older-page-retry/README.md`, `error.png`, `retry-loaded.png`.
- 该轴仍暗,理由:本任务只改客户端旧页失败态与有界重试，未触及架构依赖轴，未做 archguard 读数。

## Touches

- tasks/gap-older-page-retry-and-error-state.md (self)
- src/modules/chat-session/store/sessionHistoryPage.ts
- src/modules/chat-session/store/sessionStore.ts
- src/modules/chat-session/hooks/chatSessionController.ts
- src/modules/chat-session/hooks/chatSessionWindowController.ts
- src/modules/chat-session/utils/session/history/olderHistoryState.ts
- src/modules/chat/transcript/OlderHistoryBar.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/i18n/locales/*/chat.json
- src/modules/chat/tests/olderPageRetry.test.tsx (new)
- e2e/transcript-prefetch.spec.ts
- docs/evidence/older-page-retry/ (new)
- src/modules/chat-session/store/sessionOlderPageRead.ts (new)
- src/modules/chat/transcript/rowMessageCount.ts (new)
- src/modules/chat/utils/controlRequestId.ts (new)
- src/modules/chat/tests/inlineQuoteChip.test.tsx

## Blocker

**2026-12-15T08:15:05.668Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/store/sessionStore.ts 1224→1296 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts,server/shared/tests/hook-state-instrument-visibility.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/provider-session-ownership-architecture.test.ts,server/shared/tests/hook-state-instrument-visibility.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：e3a0e510-4436-41db-be25-8b08b7b2d82c
