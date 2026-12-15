# Claude history rows carry the live block identity — evidence

Task: `gap-transcript-claude-history-block-identity`.

The invariant this task moves to: a Claude persisted assistant row names its
content block (`<message.id>:<content block index>`), the same key
`trackStreamBlock` mints for the live frame, so the live/persisted merge joins
by identity instead of a same-turn text search. That search needed the
turn-opening user row on the page and the two copies adjacent; a mid-turn tail
window missed and the reply was drawn twice.

## Mechanism

- `ClaudeSessionsProvider.normalizeMessage` stamps `blockKey` on every
  `text` / `thinking` / `tool_use` assistant row, derived statelessly from the
  persisted row's own `apiBlockIndex` — the same index `content_block_start`
  carries on the live stream. A row without an API block index stays unkeyed
  rather than guessing, so the live frame tracker remains the authority there.
  (The content-array position is always 0: the CLI writes ONE content block per
  JSONL row, so it is not the block index.)
- A `tool_result` row shares the block key of the `tool_use` call it answers,
  via a call-id-keyed memory that is consumed by its result. An unpaired result
  carries no key, so it can never collide with another call.
- The history row and its live frame therefore carry the same `blockKey`;
  `turnEchoMembership` locates the turn from that identity and
  `pruneRealtimeSupersededByServer` retires the live copy onto the persisted row.

## Unit-level readings

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-stream-block-key.test.ts`
  — 11/11. Includes: the persisted row's key equals its live frame's key; the
  stateless derivation (an open live block on the same provider does not leak);
  two distinct same-text blocks carry different keys; a tool_use/tool_result
  pair shares one key; an unindexed row stays unkeyed.
- `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx src/modules/chat-session/tests/replyDuplicateDiagnosis.test.ts`
  — 22/22. The mid-turn tail window (no user row, tool row between echo and live
  copy) draws the reply once; the aligned and distinct-block controls stay green.
  The cross-provider diagnostic file is shared with the sibling agy/merge tasks
  after the develop merge; its Claude case now carries the persisted block key
  and asserts one row, with the unkeyed shape kept as the legacy control.
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-sessions.test.ts`
  — 34/34.
- `npm run typecheck` — exit 0.
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts`
  — 40/40.

## Real browser replay

Run with the repository's Playwright stack (real API server + Vite client,
isolated data dir), a temporary spec that serves the persisted tail page through
`page.route` and dispatches the replay frames on the app's own WebSocket:

1. Open the seeded session; its history page is the mid-turn tail window — the
   persisted echo (with `blockKey`) and a tool row, and **no turn-opening user
   row**.
2. Dispatch `stream_delta` (client clock after the echo and tool row), `stream_end`,
   then `complete`, which forces the tail refresh.
3. Read the transcript: the segment is one row, and it is the persisted row.

| Reading | Value |
| --- | --- |
| assistant rows containing the segment | 1 |
| survivor | the persisted row (`srv-seg1`, `blockKey = msg_e2e_identity:0`) |
| tool rows | 1 (untouched) |
| console | pre-existing 401/403 app noise and one sidebar DOM-nesting warning, none on the transcript path |

Screenshot: `mid-turn-refresh-one-copy.png`. Readings:
`mid-turn-refresh-one-copy.json`. The replay spec was temporary (it is not a
criterion) and is not committed; the committed artifacts are the screenshot and
the readings.

## Red-first

Mutating `readClaudeApiBlockIndex` to return `null` reds both provider cases
(persisted-row key equality; tool_use/tool_result pair) — 8 pass / 2 fail — and
restoring the file returns 11/11.
