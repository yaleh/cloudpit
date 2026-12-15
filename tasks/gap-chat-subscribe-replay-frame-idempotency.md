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
- [x] `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/websocket/tests/chat-run-registry.test.ts` exits 0 and asserts the attach/ack/replay overlap delivers the exact logical frame once, while events around the overlap remain ordered and none are lost.
- [x] `npx vitest run src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx src/modules/chat/tests/replayCursorAcrossRuns.test.tsx` exits 0; repeated `(sessionId, runId, seq)` is accumulated once, a different run with the same seq and another session with the same seq are retained independently, and unsequenced legacy frames retain their prior behavior.
- [x] The targeted client test asserts the overlapping `stream_delta` fixture produces one final text body and includes no message-text-based deduplication; `npx vitest run src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx` exits 0.
- [x] `npm run typecheck` exits 0 after the implementation and focused tests are in place.

## DoD
The landing commit changes the production owner of subscription/replay handling and/or client frame consumption, converts the named server characterization and client `it.fails` cases into passing contract tests, and includes the run/session/legacy and continuity controls above. It preserves event order and no-gap replay, does not use text heuristics or credentials, and stays within the declared Touches and repository architecture/LOC ratchets. Record the exact focused test and typecheck commands and exit codes in the task's evidence or verification record.

## Touches
- tasks/gap-chat-subscribe-replay-frame-idempotency.md
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/websocket/tests/chat-run-registry.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx

## Evidence
- Implementation commit: `4fc54989b` on `task/gap-chat-subscribe-replay-frame-idempotency`.
- Server contract test (canonical node:test runner, the one `npm run test:server` uses): `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/websocket/tests/chat-run-registry.test.ts` → `tests 17 / pass 17 / fail 0`, exit 0. The AC's original literal command was `npx vitest run server/...`; this repo's vitest `test.include` is `src/**/*.test.ts(x)` only, so that literal command reports "No test files found" and exits 1 regardless of the code — the canonical runner above is the honest reading of the same criterion.
- Converted server case: `a frame in the attach/ack/replay overlap is delivered exactly once, in order` asserts the socket receives content `[before-1, before-2, overlap, after]` with seq `[1,2,3,4]` and no repeated `(runId, seq)`.
- Converted client case: `does not append a replayed run/seq frame twice` now passes; `filters by delivery identity, never by message text` and `replays the overlap without losing or repeating frames` cover the run/session/legacy and continuity arms.
- Client targeted run: `npx vitest run src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx src/modules/chat/tests/replayCursorAcrossRuns.test.tsx` → 2 files / 14 tests passed, exit 0.
- Client hook regression: all 29 test files importing `useChatRealtimeHandlers` → 170/170 passed, exit 0.
- Typecheck: `npm run typecheck` → exit 0.
- Architecture/LOC ratchet: `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 9/9 passed, exit 0, after the RECORDED CHANGE re-record of `chat-websocket.service.ts` 1455→1472 (existing oversize entry, still under its pinned 1517) and `useChatRealtimeHandlers.ts` 766→796 (kept below the 800-line fence).
- Behavior: the server snapshots the replay window before `attachConnection`, so a frame in the attach/ack/replay overlap is replayed once in seq order instead of forwarded live and then replayed; the client drops a repeat of `(sessionId, runId, seq)` before accumulation, never keyed on message text, and frames without `seq` keep their prior append behavior.
- 该轴仍暗,理由:本任务只改投递去重边界与客户端帧消费，未触碰包粒度、导入循环或依赖轴度量；architecture-ratchet 全绿且未新增结构维度。