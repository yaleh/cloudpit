# Live frame idempotence and the identity join — evidence

Task: `gap-transcript-idempotent-reducer-merge-unification`.

The reducer used to concatenate every `stream_delta` with no frame identity, the
merge joined live and persisted rows by adjacency/text in three passes, and a
persisted page naming one row twice could render it twice. This task makes the
accumulator idempotent on `(runId, seq)`, makes `settle` idempotent, and replaces
the three merge heuristics with one identity join (`sessionStoreJoin.ts`):
`id` → the provider's content-block key → the tool-call id, with text equality
kept only as the counted unkeyed-provider fallback.

## Mechanism

- `sessionWorkspaceStreams.ts` records the last `(runId, seq)` applied per block
  bucket and treats a redelivery at or behind it as a no-op. A settled block is
  recorded in a per-session latch and is never reopened by a straggling delta; a
  second `settle` returns before it can reach the store and settle a later turn.
  `sessionWorkspaceFrames.ts` passes the frame identity through.
- `sessionStoreJoin.ts` (new) is the one join: `rejectDuplicateServerRowIds`
  (the later copy of an id is dropped, warned in dev), `collapseBlockIdentityDuplicates`
  (every state of one named block is one row), then the residual unkeyed
  adjacency fallback. `computeMerged` retires realtime rows the page already owns
  by id, block identity, or tool id, then joins the remaining rows.
  `pruneRealtimeSupersededByServer` shares `blockIdentityOf` with the join, so
  the store-time prune and the projection-time join cannot disagree.
- `sessionStoreWindow.ts` unions a detached window by the id the window was read
  `around`; equal text under a different id is another row. The offset-based page
  merge keeps its documented stable-field fallback for providers that re-mint ids
  (pinned by `sessionMessagePagination.test.ts`).
- `ChatMessagesPane.tsx` keys and addresses every row through one `messageKey()`
  (`getIntrinsicMessageKey`, which leads with `blockKey`); the old
  `transcriptRowId ?? id ?? blockKey ?? timestamp` chain is gone.

### Telemetry

`TranscriptMergeTelemetry` is the join's reading surface. It counts
`keyedIdentityJoins`, `unkeyedTextEqualityJoins` and `duplicateServerRowIds`.
The unkeyed fallback is retained (not deleted) and explicitly scheduled: it is
the only place text equality decides a fold, and every fold it makes increments
the counter. `transcriptReplayIdempotence.test.ts` pins both directions: a keyed
pair reports `keyedIdentityJoins >= 1, unkeyedTextEqualityJoins == 0`; an unkeyed
pair reports `unkeyedTextEqualityJoins >= 1, keyedIdentityJoins == 0`.

## Unit-level readings

- `npx vitest run src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts`
  — 21/21. Same log applied twice → identical transcript; a replayed prefix is a
  no-op and the missed frame lands; the cursor does not regress; two named blocks
  with identical text stay two rows; two turns with identical text stay two
  rows; duplicate server ids render once (and warn in dev); window union is by
  id; telemetry counts are separated by identity vs text.
- `npx vitest run src/modules/chat-session` — 9 files, 51/51.
- The same command plus the transcript controls (`adjacentEchoCollapse`,
  `echoSeparatedByToolRow`, `sessionStoreWindow`, `sessionMessagePagination`,
  `liveRowIdentity`, `turnEchoMembership`, `sessionMessageReconciliation`,
  `messageStreamEnd`, `turnRowGranularity`, `workSegmentLossless`,
  `transcriptProjectionIdentity`, `transcriptExport`, `unviewedSessionStreamAccumulation`,
  `replayCursorAcrossRuns`, `thinkingBurstGrouping`, `codebuddyToolRowUpsert`)
  — 25 files, 165/165 passed.
- `npm run typecheck` — exit 0 (client, server and scripts projects).
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts`
  — 40/40. The 260-line new-file ceiling holds: `sessionStoreJoin.ts` 222 lines;
  `sessionStoreRows.ts` 184; `sessionStoreWindow.ts` 260; `ChatMessagesPane.tsx`
  stays at its pinned 859.

## Red-first

- Replacing the accumulator's `sameRun && seq <= lastSeq` with `false` reds
  `transcriptReplayIdempotence.test.ts` — 1 failed / 9 passed — and
  `replyDuplicateDiagnosis.test.ts` — 1 failed / 19 passed. Restoring the file
  returns 10/10 and 11/11.
- Making `blockIdentityOf` return `null` reds the telemetry arm (the keyed pair
  then folds by text and reports `unkeyedTextEqualityJoins`), which is the arm the
  identity join exists for.

## Real browser reconnect

Real Chromium against this run's real API server + Vite client (isolated e2e data
dir); a temporary Playwright spec (not committed) wraps `window.WebSocket` and
dispatches on the app's own chat socket, and the session is allocated through the
app's own `POST /api/providers/sessions`. The reply arrives as three sequenced
`stream_delta` frames for block `msg_reconnect:0`, run `run-reconnect`; the app's
socket is then closed and the app reconnects by itself; the replay overlap (the
same seq 1–3 plus the missed seq 4) and `stream_end` are dispatched.

| Reading | Value |
| --- | --- |
| assistant rows before the reconnect | 1 |
| assistant rows after the replay | 1 |
| reply text after the replay | `idempotent replay!` (the body occurs once) |
| cursor the reconnected client sent | `lastSeq=3, runId=run-reconnect` (the cursor before the reconnect was `lastSeq=0`) |
| app reconnected on its own | true |
| Playwright verdict | 1 passed (17.7s) |

Screenshot: `reconnect-one-copy.png`. Readings: `reconnect-one-copy.json`. The
spec is temporary and not committed; the committed artifacts are the screenshot
and the readings. No private project name, token or transcript is included.
