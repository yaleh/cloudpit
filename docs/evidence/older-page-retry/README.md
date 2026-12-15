# Older-page retry and error state — evidence

Task: `gap-older-page-retry-and-error-state`.

## Criterion tests

```
npx vitest run src/modules/chat/tests/olderPageRetry.test.tsx
```

Result: 10/10 passing. Arms:

- fail-once → 2 network attempts, `failure === null`, page prepended.
- fail-twice → 2 attempts, classified `network` failure, bar renders `data-older-history="error"` + `Retry`.
- 404 → 1 attempt, `retryable: false`.
- `TimeoutError` → 1 attempt, `kind: 'timeout'`, `aborted: false`.
- `AbortError` → 1 attempt, `aborted: true`, no bar error.
- `Load all` (fetchFromServer, `limit: null`) with 500 → 1 request, slot status `error` (no automatic retry).
- controller: classified failure → `olderPageError: 'failed'`; `prependedCount === 0` with `hasMore` → `'zero-progress'` (error + Retry, not a silent revert); aborted read → no error; `Load all` failure → `olderPageError: 'failed'` while `allMessagesLoaded` stays `false` and `hasMoreMessages` stays `true`.

Regression arms: `olderHistoryBar.test.tsx`, `sessionStoreWindow.test.ts`, `chatSessionController.test.ts`, `transcriptScrollOwnership.test.tsx`, `prefetchTrigger.test.ts` — 97/97 passing. i18n locale suites — 13/13 passing.

## Real browser network evidence

```
npx playwright test e2e/transcript-prefetch.spec.ts -g "older-page retry"
```

Result: 1 passed (17.1 s). The spec serves the real backend + Vite client against the isolated e2e data dir, opens the seeded `e2e-transcript-jump` session, and injects 500 for older-page reads only (`limit != null && offset > 0`) through `page.route`, leaving the offset-0 first page intact.

Measured reading (printed by the spec):

```json
{
  "shownBefore": 70,
  "totalBefore": 4800,
  "rowsBefore": 52,
  "automaticAttempts": 2,
  "rowsAfter": 90
}
```

- `automaticAttempts = 2`: the transient 5xx got exactly one automatic retry, then the error state.
- `data-older-history="error"` with the `Retry` button visible; `shown`/`total` still `70 / 4800` (the failed page did not change the count).
- After `page.unroute`, `Retry` loaded the page: `data-older-history` returned to `page`, and drawn rows grew `52 → 90`.

Screenshots (real Chromium, captured by the spec):

- `error.png` — the bar in the error state with the preserved count and Retry.
- `retry-loaded.png` — after the manual Retry loaded the older page.

## DoD notes

- Typecheck: `npx tsc --noEmit -p tsconfig.json` → exit 0.
- Lint on changed files: oxlint → exit 0 (no errors).
- No page-size or request-protocol change: the wire still uses the existing `limit`/`offset` older-page read; only the failure accounting and retry wrapper are new.
