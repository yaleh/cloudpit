# gap-agy-edit-replacement-containment — evidence

Task: `gap-agy-edit-replacement-containment`.

## Defect

Real agy conversation `b6c3712b-6422-4f64-8de8-d4a5236e2079` failed an
edit-and-resend at anchor step 679 with
`AGY_HISTORY_EDIT_PROTOBUF: cannot safely rewrite steps.step_payload.` The
transaction journal records `state=rolled-back`, `oldText` 364 B, `replacementText`
1066 B, and `replacementText` starts with `oldText`. The old prompt appears twice
in the step payload as two complete protobuf string leaves; the store was writable,
so the refusal came only from the "the old text must not survive" assertion
(`rewritten.includes(oldBytes)` in the writer, the payload substring check in
`verify.ts`, and the FTS `oldText` count in `search.ts`).

## Change

- `agy-session-history-edit.protobuf.ts`: new `rewriteProtobufText(buffer, from, to)`.
  Extracted from `formats.ts` (together with `patchBlobColumns`) so both files stay
  under the 260-line new-file ceiling in `architecture-ratchet.baseline.json`.
  Two-phase sentinel: phase 1 swaps every rewritable wire-2 occurrence for an
  opaque sentinel and strictly refuses if any `from` byte run survives (a copy in a
  non-rewritable position still refuses); phase 2 swaps the sentinel for `to`, which
  may contain or equal `from`. Empty `from` or `from.equals(to)` returns the input
  unchanged; the result must still parse.
- `agy-session-history-edit.service.ts`: uses `patchBlobColumns` (which calls
  `rewriteProtobufText`); containment is never a rejection; empty `oldText` rewrites
  no payload bytes; every patched blob column records `sha256(rewritten)` in
  `expectedBufferHashes` for verification.
- `agy-session-history-edit.verify.ts`: the fresh-write path compares each patched
  column against `expectedBufferHashes`; the legacy/already-applied/recover path
  keeps the substring check but only demands the old text's absence when
  `!replacement.includes(oldText)`.
- `agy-session-history-edit.search.ts`: recomputes `buildRows(full)` and compares
  every FTS chunk row (index, span, both offset blobs, `user_body`, `agent_body`);
  the `old==0` assertion applies only when the replacement does not contain the old
  text. Branch (`keep-through-turn`) semantics are unchanged.

## Commands and readings

All commands run in the task worktree
`/data/home/yale/work/claudecodeui-worktrees/gap-agy-edit-replacement-containment`.

### Focused edit/recovery suite

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-session-history-edit.test.ts
```

Reading: `tests 16 / pass 16 / fail 0 / duration_ms 4683.54`. The four new
containment arms (`append`, `prepend`, `middle`, `equality`) each commit a real
edit through the shipped `applyEdit`, assert the exact replacement on every
storage surface, and prove an immediate retry is `already-applied` with no further
write (`hashStorage` before/after equal). The three new `rewriteProtobufText` unit
cases cover append/prepend/middle/equality leaves, the non-wire-2 refusal arm, and
the inert empty/identical edits.

### Typecheck

```
npx tsc --noEmit -p server/tsconfig.json
```

Reading: exit 0, no diagnostics.

### Provider test LOC ratchet

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/provider-runtime-contract.test.ts
```

Reading: `tests 10 / pass 10 / fail 0`; the ratchet passes at the re-pinned
103,391 lines (RECORDED CHANGE comment in the contract test records the +89 lines
of containment acceptance).

### Architecture ratchet (260-line new-file ceiling)

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/shared/tests/architecture-ratchet.test.ts
```

Reading: the `lineBudget` dimension is green — `formats.ts` 257, `service.ts` 254
and the new `agy-session-history-edit.protobuf.ts` 64 lines are all under the
260-line new-file ceiling, and the pinned grandfathered total does not rise. The
only remaining red in this file is the pre-existing develop reading
`oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→855`
(`edaad06d3` grew the file without moving its baseline), which this task does not
touch and which is unchanged from develop.

### Real journal offline replay (read-only)

```
npx tsx --tsconfig server/tsconfig.json \
  docs/evidence/gap-agy-edit-replacement-containment/replay.mjs
```

The replay reads the real journal `oldText` / `replacementText`, byte-copies the
real conversation DB to a temp dir, opens the copy readonly, and calls
`rewriteProtobufText` in memory. It never calls `applyEdit`,
`rewriteConversation`, `restore`, or any other writer entry point, and it prints
no text or JWT from the journal.

Reading (2026-12-14, real store `/home/yale/.gemini/antigravity-cli`):

```json
{
  "conversationId": "b6c3712b-6422-4f64-8de8-d4a5236e2079",
  "anchorStepIndex": 679,
  "journalState": "rolled-back",
  "oldTextBytes": 364,
  "replacementTextBytes": 1066,
  "replacementStartsWithOld": true,
  "payloadBytes": 3936,
  "payloadSha256": "cbfa23520700c16d0a401851105dfbf1a7865b2b1dd13bd4710ca67ec4c69d56",
  "rewrittenSha256": "91eb7512c4909f14473eabfb6f3b5d19a1fbfffec7402890e488e09c94934328",
  "leavesEqualReplacement": 2,
  "reparses": true,
  "beforeSha256": {
    "conversations/b6c3712b-6422-4f64-8de8-d4a5236e2079.db": "a4e523423ed2be4e3e5c58117dd510e684adfab3538a36967c9882e5e0219635",
    "brain/b6c3712b-6422-4f64-8de8-d4a5236e2079/.system_generated/logs/transcript_full.jsonl": "218f4f342072c1a050453e36af279dcdce148a0c895f08b3d0660a9c5eeb8fd8",
    "brain/b6c3712b-6422-4f64-8de8-d4a5236e2079/.system_generated/logs/transcript.jsonl": "d659489ddf9dd8780108bfc160974f0372138e473dc9957f347a756d07cad805",
    "edit-transactions/b6c3712b-6422-4f64-8de8-d4a5236e2079/journal.json": "c02353da4f281dd40242e2d05e68318bef47d327930ddf37e231395d0c412204"
  },
  "afterSha256": {
    "conversations/b6c3712b-6422-4f64-8de8-d4a5236e2079.db": "a4e523423ed2be4e3e5c58117dd510e684adfab3538a36967c9882e5e0219635",
    "brain/b6c3712b-6422-4f64-8de8-d4a5236e2079/.system_generated/logs/transcript_full.jsonl": "218f4f342072c1a050453e36af279dcdce148a0c895f08b3d0660a9c5eeb8fd8",
    "brain/b6c3712b-6422-4f64-8de8-d4a5236e2079/.system_generated/logs/transcript.jsonl": "d659489ddf9dd8780108bfc160974f0372138e473dc9957f347a756d07cad805",
    "edit-transactions/b6c3712b-6422-4f64-8de8-d4a5236e2079/journal.json": "c02353da4f281dd40242e2d05e68318bef47d327930ddf37e231395d0c412204"
  },
  "byteIdentical": true,
  "writerEntryPointsCalled": false
}
```

- The real step 679 payload (3936 B) rewrites to a valid protobuf; both affected
  leaves read back exactly as `replacementText`; the rewritten sha256 is a
  deterministic function of the two input buffers.
- The real conversation DB, both transcripts, and the journal are byte-identical
  before and after the replay; the journal remains `rolled-back`.
- No JWT or journal text appears in this evidence; the journal is referenced only
  by path and the counts/sha256 readings above.
