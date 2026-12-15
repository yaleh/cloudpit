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

- `olderPageRetry.test.tsx` 10/10; `olderHistoryBar` 13/13; `inlineQuoteChip` 5/5; `chatSessionController` 15/15; `transcriptScrollOwnership` 48/48; `sessionStore` 2/2 — green on the merged tree.
- Architecture ratchet 9/9 and pin-freshness 4/4: census moved `sessionStore.ts` 1224→1200, `chatSessionController.ts` 712→721, `ChatInterface.tsx` 1834→1825; `lineBudget.totalLines` re-pinned 314111→314087 (per-file grandfathered sum kept equal) so all 7 targeted freshness pins equal their measurements at tolerance 0; no oversize pin raised.
- Provider/session ownership contract 6/6: hooks owner 6615→6213 (Δ-402), store 2808→3680 (Δ+872); no provider-name branch added.
- `npx tsc --noEmit -p tsconfig.json` and `-p server/tsconfig.json` exit 0; oxlint on changed files exit 0.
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
- server/shared/tests/architecture-ratchet.baseline.json

## Blocker

**2026-12-15T11:13:30.840Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=314111 measured=314087 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts,server/shared/tests/architecture-ratchet-pin-freshness.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：2d2b2eee-7984-4590-a153-5448be31f635
