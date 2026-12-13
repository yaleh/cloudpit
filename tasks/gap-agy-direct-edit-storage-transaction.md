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
- [x] A product-owned, separately named writer service has a version/schema-gated API and sole private-store write ownership; tests prove the transcript reader remains read-only and unsupported agy versions/layouts return an explicit error before changing a byte.
- [x] Seeded ordinary-checkpoint and subagent/checkpoint fixtures exercise the measured shapes; after an edit, the old user step and suffix are absent from every root transcript, byte chunk, and SQLite step read, while the retained-prefix bytes and hashes are unchanged and SQLite integrity check passes.
- [x] Reassembled byte chunks form valid JSONL and concatenate exactly to the root log; regenerated summary and FTS chunks/offsets index the exact replacement, exclude old text (old query count zero, replacement query count exactly one), and agree on maximum step.
- [x] Repeating the same anchor edit is idempotent; injected interruption at each transaction phase recovers to exactly complete-before or complete-after state, verified by journal state, integrity checks, and full reads.
- [x] For subagent fixtures, all pre-target subagent rows/references remain and only child/reference records in the truncated tail are removed; no blanket subagent deletion occurs.
- [x] Unsupported version/schema test compares the original database and all related files byte-for-byte after rejection; backup/restore and close/reopen or cross-process reload tests prove recoverability without workspace rollback.

## DoD
A reproducible product test suite proves the storage transaction, interruption recovery, FTS/search invariants, and subagent prefix semantics on fixture copies. In addition, operate the product-owned path against an isolated real agy 1.5.30 session, then close/reopen or reload through another process and verify exact replacement, retained-prefix hashes, search results, backup/restore readiness, and database integrity. Fixtures alone, a `/tmp` probe script, or a plan do not satisfy this landing bar; no original private data or credentials may be copied into the repository.

## Touches
- tasks/gap-agy-direct-edit-storage-transaction.md
- server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts (new; sole private-store writer, transaction/recovery)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.formats.ts (new; measured format/protobuf/chunk/journal helpers)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.gate.ts (new; version/schema/anchor preflight and metadata park scan)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.search.ts (new; summary + FTS regeneration and verification)
- server/modules/providers/list/agy/sessions/agy-session-history-edit.verify.ts (new; post-mutation end-to-end verification)
- server/modules/providers/tests/agy-session-history-edit.test.ts (new)
- server/modules/providers/tests/agy-session-history-edit-recovery.test.ts (new)
- server/modules/providers/tests/agy-session-history-edit.fixtures.ts (new; synthetic measured-shape fixtures)
- scripts/suite-duration-baseline.tsv
- server/modules/providers/tests/provider-runtime-contract.test.ts (re-pinned provider test LOC budget after the pre-exit merge)
- server/modules/providers/tests/agy-read-facets.test.ts (scoped the read-facet DB guard to the read path, excluding the new write owner)

## 验证记录

- Tests: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-session-history-edit.test.ts` → 7/7 pass; `...-recovery.test.ts` → 9/9 pass; both files together → 16/16 pass (2026-12-13).
- Ratchets/baseline: `architecture-ratchet.test.ts` + `quay-test-script.test.ts` → 29/29 pass; every new source file is ≤260 lines; the duration rows were appended by `scripts/reseal-change-impact-pins.mjs` (coverage 90.24%).
- Type/static: `npx tsc --noEmit -p server/tsconfig.json` exits 0; `oxlint` on all new files prints nothing.
- Real agy 1.5.30 ordinary session, isolated copy (originals never written): copied `8ecd061d-196b-4f50-a6f7-7c1ee22c424e` into an isolated root, anchor step 20, replacement `AGY-DIRECT-EDIT-REPLACEMENT-8ECD`; `applyEdit` → status=applied, stepCount=21, retainedPrefixSha256=e2abc7fad99912b519b56a17368f4d42160579e442876a93584a208e4143539a.
- Separate-process readback: transcript maxStep=20, suffixRows=0, old text occurrences in transcript_full/compact/chunks = 0/0/0, chunkConcatFull=true, chunkConcatCompact=true, SQLite step max=20 (21 rows), stepHasNew=true, stepHasOld=false, integrity=ok, summary.step_count=21, FTS chunk max step=20, FTS old=0/new=1, journal=committed, backupFiles=22 (backup transcript still contains the old prompt 3 times → restore readiness).
- Backup/restore on the isolated real copy: `restore()` → old prompt occurrences=3, SQLite max step=273, integrity=ok, journal=rolled-back.
- Conservative checkpoint gate on the real subagent/checkpoint session `b6c3712b-6422-4f64-8de8-d4a5236e2079`: anchor step 43 is retained in `gen_metadata`, so the transaction returns `AGY_HISTORY_EDIT_CHECKPOINT_RETAINED` before writing a byte (Plan item 4); the subagent prefix/reference semantics are covered by the seeded fixture.
- Originals: `sha256sum -c` over the two conversation databases, `conversation_summaries.db`, and both `transcript_full.jsonl` files reports OK; no private data or credentials were committed (fixtures are synthetic ASCII).
- Editing chat history did not touch workspace files: the fixture keeps a project file byte-identical, and the real run only operated on the isolated agy root.
- Ratchet integration re-verified after the pre-exit `git merge develop` (2026-12-13, this worker): the merged corpus tripped two sibling pins — `provider-runtime-contract.test.ts` (provider test LOC 99,912 > 99,272) and `agy-read-facets.test.ts` (its read-facet guard scanned the new write owner's `conversations/<id>.db` path). Fixed by scoping that guard to the read path (the `agy-session-history-edit.*` writer is excluded because it must open the database) and re-pinning the budget to the measured 99,918. Re-runs: provider-runtime-contract 10/10, agy-read-facets 17/17, architecture-ratchet 9/9, quay-test-script 20/20 (duration coverage valid), `tsc --noEmit -p server/tsconfig.json` exit 0.
- Independent re-run in the landing session (2026-12-13): the isolated-copy `applyEdit` reproduced status=applied, stepCount=21 and retainedPrefixSha256=e2abc…539a; the separate-process readback reproduced transcript maxStep=20, suffixRows=0, old occurrences 0/0/0 across root/compact/chunks, chunk concatenation true for both streams, SQLite 21 rows with integrity=ok, summary.step_count=21, FTS old=0/new=1 and journal=committed, backupFiles=22. `restore()` reproduced old-prompt occurrences=3, SQLite max step=273 and integrity=ok with journal=rolled-back, and every restored file matched the original source byte-for-byte. The real subagent/checkpoint copy again refused with `AGY_HISTORY_EDIT_CHECKPOINT_RETAINED` at anchor 43.

该轴仍暗,理由:本任务只新增 agy 私有存储写入叶子模块及其测试，不新增跨包依赖或架构环，L_G/L_D 读数不变。