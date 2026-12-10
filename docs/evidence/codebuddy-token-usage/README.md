# CodeBuddy token usage: live `token_budget` + historical `/token-usage`

Raw readings behind `codebuddy-live-token-budget-and-usage`. Every file here is a
measured artifact, not an illustration.

## 1. Environment

- Real `codebuddy` **2.190.0** on PATH, operator credential copied (byte for byte)
  into an isolated HOME under `tmp/`; the real credential file was never written.
- The isolated app instance runs this tree's build (`buildSha == HEAD`
  `2f680e12151321d12d9ec27318639cb2e0513572`), non-production loopback port.
- Live turns use model **`hy4flash-free`**. This is the route that emits nonzero
  `usage_update` frames; see §5 for why the paid `hy4std` default does not.

## 2. Live run: three real turns (`live-run-readings.json`)

| turn | legacy `status:'usage'` tokens | `token_budget` frames | zero-used budget frames |
| --- | --- | --- | --- |
| 1 | `0`, `58417`, `58417` | `58417` ×2 | **0** |
| 2 | `58417`, `58417`, `26285` | `58417` ×2, `26285` | **0** |
| 3 | `26285`, `26285`, `26332` | `26285` ×2, `26332` | **0** |

- The first-turn `usage_update {used:0}` arrives as the legacy `status:'usage'`
  row and produces **no** `token_budget` frame.
- Every nonzero frame produces `breakdown.input + breakdown.output === used`
  (`outputTokens` is deliberately 0: the frame carries one total, not a split).
- The last budget frame is `used=26332, total=960000`; the transcript's last
  `context-usage` row is `26332` (`transcript.jsonl`).

Raw app WebSocket frames: `ws-frames.json`.

## 3. Historical route

### 3.1 This live session (`token-usage.json`)

```json
{"used":26332,"total":960000,
 "contextOccupancy":{"used":26332,"total":960000},
 "inputTokens":0,"outputTokens":0,"breakdown":{"input":0,"output":0}}
```

The ACP-written transcript for this session contains `context-usage` rows and
**no `model-usage` row** (`transcript.jsonl`: 3 `context-usage`, 0 `model-usage`).
The reader therefore reports the measured occupancy and leaves `sessionSpend`
absent instead of fabricating a zero-spend total.

### 3.2 A real transcript that DOES carry `model-usage` (`history-token-usage.json`)

The same built server, seeded with a real transcript produced earlier by the
same CLI on this host (`~/.codebuddy/projects/tmp-cbmx/01a25e28-….jsonl`),
indexed by the product's own synchronizer:

| reading | value |
| --- | --- |
| raw `model-usage` row sum | `input 24937`, `output 46` |
| raw last `context-usage` | `25792` |
| `GET /token-usage` `sessionSpend` | `{inputTokens:24937, outputTokens:46, totalTokens:24983}` |
| `GET /token-usage` `contextOccupancy` | `{used:25792, total:960000}` |

So the route's session totals equal the transcript's per-row sums. A transcript
with no usage row at all returns `unsupported` (criterion test), not zeros.

## 4. Page composer chip

`composer-chip.png` (real page, isolated instance).

| reading | value |
| --- | --- |
| chip text | `26K` / `tokens` |
| chip title | `26332 tokens used` |
| samples while a turn ran | 11, all `26332`, none `0` |

The chip's number is `contextOccupancy.used` (26332), matching the last live
frame and the last transcript `context-usage` row. The live budget frames were
also received by the page's own socket (`pageReceivedTokenBudgets`).

## 5. Why the free-model route (`acp-free-model.jsonl`)

A direct stdio probe of the same binary measured:

- default model `hy4std`: one `usage_update {used:0,size:960000}` per session,
  no nonzero frame (three prompts, with and without a Bash tool call; also no
  `session/load` usage frame);
- `hy4flash-free`: the same `used:0` placeholder, followed by nonzero
  `usage_update` frames (58675, 58675, 58675, 25393) carrying `_meta.usage`.

`acp-free-model.jsonl` is the raw frame log for that second run. The normalized
frames above are the app's view of the same wire.

## 6. Negative control

- Removing the server append (`normalizeCodebuddyAcpUpdate` returning only the
  legacy `status:'usage'` frame) reds `codebuddy-token-usage.test.ts` AC1/AC2/AC3
  and the resident live-wire assertion in `codebuddy-resident-acp.test.ts`:
  `tests 14 / pass 10 / fail 4`.
- Removing the client append (`setLiveFrame(...)` in
  `useChatRealtimeHandlers.ts`) reds the frontend chip tests, codebuddy included:
  `4 failed | 4 passed` of 8.
- Restored: server `14/14`, frontend `8/8`.

The frontend scoping test consumes already-normalized frames by design, so the
server-side mutation alone cannot red it; the two mutations together pin both
the producer and the consumer.

## 7. Suite readings

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/codebuddy-token-usage.test.ts \
  server/modules/providers/tests/codebuddy-resident-acp.test.ts
  tests 14 / pass 14 / fail 0

npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
  Tests 8 passed (8)

npm run typecheck
  exit 0

architecture-ratchet + server-import-cycle-budget
  tests 20 / pass 20 / fail 0
```
