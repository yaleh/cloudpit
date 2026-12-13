---
id: gap-agy-direct-edit-storage-transaction
title: "agy direct edit storage transaction: atomically truncate SQLite,
  transcript chunks, summary, and FTS"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
Build a product-owned storage transaction for arbitrary anchored agy history edits. Isolated experiments on ordinary checkpointed session `8ecd061d-196b-4f50-a6f7-7c1ee22c424e` and subagent/checkpoint session `b6c3712b-6422-4f64-8de8-d4a5236e2079` support direct truncation of SQLite steps, root transcript, and byte-chunk transcript; earlier root-only edits resurrected the old user step because chunk streams were not truncated. This edits agy's local private storage: add a separately named write owner/service, and keep all writes out of the read-only transcript reader. Editing chat history is not a workspace/file rewind and must not roll back workspace files. FTS/search consistency is a hard success gate: never report success unless summary and FTS chunks/offsets index exactly the replacement and exclude old text. Subagent semantics preserve history before the edited user step and remove only child/reference records in the truncated tail, never all subagents as a blanket fork bypass. Gate storage format/version, backup/restore, and close/reopen or cross-process reload as production safety requirements; initially support measured version 1.5.30 only. Do not use `/tmp` probe scripts as product implementation. Use fixtures based on measured shapes, not original private data or credentials.

<!-- dedup-ref --> Related prior tasks `agy-dsh-edit-anchor-readiness`, `gap-agy-edit-first-message`, `gap-agy-edit-fork-projection`, `gap-agy-edit-fork-frontend`, and `chat-edit-as-new-fallback` are already done and distinct: they cover feasibility/anchors, first-message detachment, ACP fork projection, frontend acceptance, and explicit as-new behavior, not product-owned atomic private-store truncation plus chunk/FTS consistency. Granularity advice: source/test/suite-duration files have `peers=[]`; this remains separate as an independent storage transaction deliverable.

## Plan
1. Gate the measured agy version and database schema, then preflight the exact anchor, step ordering, and every relevant adjunct table; unsupported layouts fail closed without mutation. The caller owns exclusive edit locking and closing the host before invoking this primitive.
2. Create a recoverable before-snapshot and edit journal before mutation. In one recoverable/idempotent operation truncate the exact target step and later rows from SQLite steps and per-step adjunct tables, root `transcript_full`/`transcript`, and byte chunks. Reassemble the complete JSONL byte stream, truncate at the exact boundary, and rechunk at the measured size; preserve retained-prefix bytes exactly.
3. Update summary and FTS from the existing transcript normalizer as authoritative source, including exact chunk/offset consistency. Treat FTS verification as part of transaction success, not deferred repair.
4. Recover or restore atomically after interruption, permitting only complete-before or complete-after states. Handle `gen_metadata` and checkpoint state conservatively: detect and park if target content is retained there rather than guessing protobuf mutations.
5. Exercise ordinary checkpointed and subagent/checkpoint fixtures, including repeat edit at the same anchor, integrity checks, reload, and interruption injection at every phase. Never roll back workspace files.

## AC
- [ ] A product-owned, separately named writer service has a version/schema-gated API and sole private-store write ownership; tests prove the transcript reader remains read-only and unsupported agy versions/layouts return an explicit error before changing a byte.
- [ ] Seeded ordinary-checkpoint and subagent/checkpoint fixtures exercise the measured shapes; after an edit, the old user step and suffix are absent from every root transcript, byte chunk, and SQLite step read, while the retained-prefix bytes and hashes are unchanged and SQLite integrity check passes.
- [ ] Reassembled byte chunks form valid JSONL and concatenate exactly to the root log; regenerated summary and FTS chunks/offsets index the exact replacement, exclude old text (old query count zero, replacement query count exactly one), and agree on maximum step.
- [ ] Repeating the same anchor edit is idempotent; injected interruption at each transaction phase recovers to exactly complete-before or complete-after state, verified by journal state, integrity checks, and full reads.
- [ ] For subagent fixtures, all pre-target subagent rows/references remain and only child/reference records in the truncated tail are removed; no blanket subagent deletion occurs.
- [ ] Unsupported version/schema test compares the original database and all related files byte-for-byte after rejection; backup/restore and close/reopen or cross-process reload tests prove recoverability without workspace rollback.

## DoD
A reproducible product test suite proves the storage transaction, interruption recovery, FTS/search invariants, and subagent prefix semantics on fixture copies. In addition, operate the product-owned path against an isolated real agy 1.5.30 session, then close/reopen or reload through another process and verify exact replacement, retained-prefix hashes, search results, backup/restore readiness, and database integrity. Fixtures alone, a `/tmp` probe script, or a plan do not satisfy this landing bar; no original private data or credentials may be copied into the repository.

## Touches
- tasks/gap-agy-direct-edit-storage-transaction.md
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts (new; sole private-store writer)
- server/modules/providers/tests/agy-session-history-edit.test.ts (new)
- server/modules/providers/tests/agy-session-history-edit-recovery.test.ts (new)
- scripts/suite-duration-baseline.tsv