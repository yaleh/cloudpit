---
id: gap-agy-checkpoint-metadata-rewind
title: Make agy direct history edits work with retained gen_metadata checkpoints
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal
Make the shipped agy direct-edit path usable when a real prompt-generated `gen_metadata` checkpoint retains the edited user message. Keep the current fail-closed refusal until the agy 1.5.30 metadata schema and its relationship to transcript steps are demonstrated; do not infer step ownership from metadata row `idx` or apply generic byte replacement to opaque records. Implement schema-aware suffix checkpoint pruning or an agy-supported checkpoint rebuild, preserving all proven pre-anchor state. Never mutate production data, bypass backup/recovery, weaken FTS as a success gate, or roll back workspace files.

<!-- dedup-ref --> Related completed tasks `gap-agy-direct-edit-storage-transaction`, `gap-agy-direct-edit-send-integration`, and `gap-agy-direct-edit-real-acceptance` established the writer, product path, and fail-closed behavior, but their real acceptance had to delete appended metadata rows in isolated test preparation between edits; this task closes that remaining product limitation rather than duplicating those deliverables.

## Plan
1. Use isolated agy 1.5.30 copies and real ACP writes to identify/version-pin the metadata encoding, checkpoint ownership and transcript-step boundary; prove which records are before, at, and after an edit anchor, including prompt retention across a fresh process.
2. Implement a schema-aware writer operation that either removes only validated checkpoint records in the edited suffix or rebuilds checkpoints through an agy-supported path. Preserve prefix checkpoints and refuse unknown versions, malformed records, unresolved references, or ambiguous boundaries before mutation.
3. Include metadata mutation in the existing snapshot, journal, restore and recovery boundary; verify stored transcript, metadata, summary and FTS agree before reporting success or sending the replacement prompt.
4. Add synthetic prefix/suffix/mixed-reference and malformed/unknown-schema tests, interruption coverage, and real ACP acceptance on ordinary and subagent/checkpoint copies. Remove test-only metadata deletion so sequential edits exercise the shipped product path without fixture surgery.

## AC
- [x] A version-pinned decoder or agy-supported rebuild is backed by sanitized agy 1.5.30 evidence and tests that prove the metadata-to-step mapping; no code assumes `gen_metadata.idx` equals a transcript step without that evidence.
- [x] On an isolated real post-prompt checkpoint that retains the target text, `chat.edit-send` succeeds through the shipped path without test-side deletion or manual metadata cleanup; pre-anchor checkpoint state remains valid, target/suffix checkpoint state is removed or rebuilt, and fresh-process `session/load` followed by a replacement prompt succeeds.
- [x] After the operation, database integrity passes; the retained transcript prefix is unchanged; old text and removed suffix are absent from SQLite steps, root/chunk transcripts, metadata, summary and FTS; replacement is present exactly once at the edited anchor and once in FTS; no workspace file changes.
- [x] Unknown agy versions, metadata schema versions, malformed records, unresolved step references and injected transaction interruptions either fail before mutation or recover to exactly the complete-before/complete-after state; tests verify byte-identical refusal and metadata backup/restore.
- [x] Ordinary and subagent/checkpoint real-copy tests each complete two sequential edits with an ACP reconnect between edits, `v4.1flash`, `end_turn`, zero tool calls, correct retained-prefix semantics and FTS old=0/new=1, with unchanged source hashes and no test-only metadata surgery.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-history-edit.test.ts server/modules/providers/tests/agy-session-history-edit-recovery.test.ts server/modules/providers/tests/agy-direct-edit-send.test.ts` and `npx playwright test e2e/agy-direct-edit-resend.spec.ts` both exit 0 on the final tree, with updated redacted evidence describing real metadata handling.

## DoD
Operate the shipped product path against isolated ordinary and subagent/checkpoint agy 1.5.30 sessions whose real `gen_metadata` contains the edited prompt. Perform two sequential edits per sample, recreating the isolated ACP connection between edits; do not clear or rewrite metadata outside the product operation. Verify checkpoint prefix preservation and suffix removal/rebuild, database integrity, summary and FTS consistency, no old text across storage surfaces, successful reload and replacement prompt, backup/restore, recovery, and unchanged original hashes and workspace files. Record redacted repository-relative evidence. If schema semantics remain unknown, the task is not complete and the safe refusal remains in place.

## Touches
- tasks/gap-agy-checkpoint-metadata-rewind.md
- server/modules/providers/list/agy/sessions/agy-session-history-edit.gate.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts
- server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts
- server/modules/providers/tests/agy-session-history-edit.test.ts
- server/modules/providers/tests/agy-session-history-edit-recovery.test.ts
- server/modules/providers/tests/agy-session-history-edit.fixtures.ts
- server/modules/providers/tests/agy-direct-edit-send.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- e2e/agy-direct-edit-resend.spec.ts
- e2e/support/agy-direct-edit-samples.mjs
- docs/evidence/agy-direct-edit-real-acceptance/README.md
- docs/evidence/agy-direct-edit-real-acceptance/readings.json
- scripts/suite-duration-baseline.tsv

## Execution notes
- Decoder: a `gen_metadata` row is the measured protobuf envelope; its string leaves carry `resp_<id>` tokens, and the same token appears in exactly one `steps` payload. `gen_metadata.idx` is a generation ordinal, NOT a transcript step (measured: row 115 covers steps 280..298). The writer never maps by `idx`.
- Prune: target/suffix generation records (any referenced step >= anchor, or the record that retains the typed prompt) are deleted inside the same SQLite transaction as the step truncation, so snapshot/journal/restore/recovery cover them. Pre-anchor records stay byte-identical; non-generation surfaces, undecodable/ambiguous records and unresolved response ids still refuse before mutation.
- Real ACP probe (isolated b6c copy, anchor 43): edit 1 on a retained checkpoint applied and pruned 116→16 generation rows; a fresh `agy acp` `session/load` + `v4.1flash` prompt returned `end_turn`; the real turn appended one checkpoint; edit 2 applied without fixture surgery; the second fresh `session/load` + prompt returned `end_turn`; FTS old=0/new=1; integrity `ok`. The playwright acceptance then passed both real-copy samples (3/3, exit 0) on the merged tree, each with two sequential edits, distinct ACP pids per edit, `end_turn`, zero tool calls, and `checkpointGate.applied: true` on an unmodified post-turn copy.
- 该轴仍暗,理由:本任务只改 agy 私有存储写入器的元数据解码/剪枝,不新增模块或包边界、不改变跨层依赖,archguard 架构轴不适用于本变更。