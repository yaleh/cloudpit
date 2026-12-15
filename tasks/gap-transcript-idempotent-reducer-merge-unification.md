---
id: gap-transcript-idempotent-reducer-merge-unification
title: "Transcript: make live frame application idempotent and unify the
  live/history merge by row identity"
status: todo
labels:
  - gap
  - architecture
  - P1
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-transcript-claude-history-block-identity
  - gap-transcript-agy-durable-turn-identity
---
## Proposal

The live delta accumulator appends every `stream_delta` it receives; it has no frame identity, so a replay during an open block duplicates the prose. The merge is also three heuristic passes (`pruneRealtimeSupersededByServer`, `dedupeAdjacentAssistantEchoes`, `foldUnkeyedAssistantEchoesAcrossToolRows`) that cover adjacent/text-equal shapes but not identity gaps. Tasks 1 and 2 remove the two provider-side identity gaps; this task makes the reducer idempotent and unifies the join so a replay, a reconnect or a duplicate page row cannot draw twice. Legacy unkeyed providers stay on a counted, explicit fallback until their identity lands.

<!-- dedup-ref --> Related, distinct, kept separate: `gap-chat-subscribe-replay-frame-idempotency` (done) already drops a repeated `(sessionId, runId, seq)` in `useChatRealtimeHandlers.ts` before accumulation, and `gap-client-session-workspace-owner` (done) already buckets deltas per `(session, blockKey)` in `sessionWorkspaceStreams.ts`; those two are the upstream guard this task treats as a control, while its own ground is accumulator-level idempotence, `settle` idempotence, one identity join, the dev invariants and the single render key. `gap-chat-unkeyed-assistant-echo-across-tool-row` (done) added the cross-tool-row fallback pass; `gap-chat-stream-block-join-by-key` (done) added the client-side block join. Open-task dedup: `task_list` over `todo`/`ready` for `idempotent`, `transcript` and `blockKey` found no task claiming this mechanism.

## Plan

1. In `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts`, drop frames whose `(runId, seq)` is not newer than the applied cursor; buffer replay frames until `chat_subscribed` ack, and reset the cursor only on ack. Keep the ack's reconciliation.
2. Make `src/modules/chat-session/store/sessionWorkspaceStreams.ts` accumulate by `(blockKey, seq)` and treat a redelivered `seq` as a no-op; `settle` after `settle` is a no-op and must not resurrect a row.
3. Replace the three merge passes with one identity join in `src/modules/chat-session/store/sessionStoreRows.ts` / `sessionStoreTokenUsage.ts`: server rows and live rows keyed by the canonical row identity; the persisted row owns the fields, the surviving React key is stable. Text equality is only for unkeyed providers and is counted in telemetry.
4. Add dev invariants: duplicate server row ids; duplicate rendered keys; `seq` regression. Pagination union is by id, not boundary text (`sessionStoreWindow.ts`, `sessionMessagePagination.ts`).
5. Unify the render key in `src/modules/chat/transcript/ChatMessagesPane.tsx` through one `messageKey()`; remove the `transcriptRowId ?? id ?? blockKey ?? timestamp` fallback chain.
6. Tests: apply the same event log twice → identical transcript; replay a prefix → no-op; duplicate server id separated by a row → one; two identical named blocks → two; reconnect mid-stream → one. Extend `src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts` and add `src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts` if a new file is cleaner.
7. Real browser evidence: a reconnect mid-stream draws one copy; commit a sanitized screenshot under `docs/evidence/gap-transcript-idempotent-reducer-merge-unification/`.
8. Run typecheck, the focused frontend/server suites, and the ratchets; update `scripts/suite-duration-baseline.tsv` for any new server test file.

## AC

- [ ] A `(runId, seq)` guard drops already-applied frames; replaying a prefix is a no-op.
- [ ] A redelivered delta during an open block does not change the accumulated text; the delta buffer is idempotent for that frame.
- [ ] `settle` after `settle` is a no-op and never resurrects a row.
- [ ] The merge is one identity join; text equality is used only for unkeyed providers and is counted in telemetry.
- [ ] Duplicate server row ids are rejected in dev and never render twice; pagination union is by id.
- [ ] Two distinct named blocks with identical text remain two rows (negative control).
- [ ] Applying the same event log twice produces an identical transcript; a real browser reconnect shows one copy.
- [ ] Typecheck, the focused suites and the ratchets pass; the legacy fallback is either deleted or explicitly scheduled with telemetry evidence.

## DoD

Demonstrate a reconnect mid-stream in a real browser: the reply draws once and the applied cursor does not regress. Run the idempotence/property tests, the existing merge controls, typecheck and the ratchets; record exit codes and pass counts. Keep the two negative controls green (two named blocks with identical text; two different turns with identical text). No report-surface change and no task/session write from the transcript path.

## Touches

- tasks/gap-transcript-idempotent-reducer-merge-unification.md
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/store/sessionWorkspaceStreams.ts
- src/modules/chat-session/store/sessionStoreRows.ts
- src/modules/chat-session/store/sessionStoreTokenUsage.ts
- src/modules/chat-session/store/sessionStoreWindow.ts
- src/modules/chat-session/utils/session/history/sessionMessagePagination.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts
- src/modules/chat-session/tests/transcriptReplayIdempotence.test.ts (new)
- scripts/suite-duration-baseline.tsv (only if a new server test file is added)
- docs/evidence/gap-transcript-idempotent-reducer-merge-unification/ (new)
