---
id: gap-chat-subscribe-replay-frame-idempotency
title: Make chat replay delivery idempotent
status: ready
labels:
  - gap
  - defect
  - chat
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
The subscribe attach/replay overlap can deliver one logical server frame twice: the live stream reaches the newly attached socket while replay sends the same run event. Treat delivery as one contract across server and client: eliminate duplicate delivery at the source where practical and make client consumption idempotent by `(sessionId, runId, seq)` before `stream_delta` accumulation. Do not deduplicate by message text. Preserve event order and no-gap replay for events occurring during subscription. Keep this task limited to sequenced delivery/replay identity; it does not cover persisted assistant echoes across tool rows or provider block identity.

## Plan
Turn the server race characterization into an expected-once test and convert the client duplicate-frame `it.fails` regression into a passing test using the exact overlapping attach/replay fixture. Implement deduplication at the owning subscription/replay boundary and/or client frame-consumption boundary as needed to guarantee the contract end to end. Add focused coverage for a repeated sequence in one run, a new run restarting sequence at 1, independent sessions reusing a sequence, unsequenced legacy frames, and replay continuity/order with no lost frames. Prefer existing test files; add a server test file only if ownership requires it, and then declare its duration-baseline entry in Touches.

## AC
- [ ] `npx vitest run server/modules/websocket/tests/chat-run-registry.test.ts` exits 0 and asserts the attach/ack/replay overlap delivers the exact logical frame once, while events around the overlap remain ordered and none are lost.
- [ ] `npx vitest run src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx src/modules/chat/tests/replayCursorAcrossRuns.test.tsx` exits 0; repeated `(sessionId, runId, seq)` is accumulated once, a different run with the same seq and another session with the same seq are retained independently, and unsequenced legacy frames retain their prior behavior.
- [ ] The targeted client test asserts the overlapping `stream_delta` fixture produces one final text body and includes no message-text-based deduplication; `npx vitest run src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx` exits 0.
- [ ] `npm run typecheck` exits 0 after the implementation and focused tests are in place.

## DoD
The landing commit changes the production owner of subscription/replay handling and/or client frame consumption, converts the named server characterization and client `it.fails` cases into passing contract tests, and includes the run/session/legacy and continuity controls above. It preserves event order and no-gap replay, does not use text heuristics or credentials, and stays within the declared Touches and repository architecture/LOC ratchets. Record the exact focused test and typecheck commands and exit codes in the task's evidence or verification record.

## Touches
- tasks/gap-chat-subscribe-replay-frame-idempotency.md
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/tests/chat-run-registry.test.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx