---
id: gap-agy-direct-edit-real-acceptance
title: Prove agy direct edit transaction on isolated 1.5.30 sessions and browser
  reload
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-direct-edit-send-integration
---
## Proposal
Prove the shipped direct-edit product path against isolated agy 1.5.30 on ordinary checkpointed and subagent/checkpoint session copies, never the originals. Run two sequential edits per sample; between edits terminate and recreate only the isolated ACP connection, then load to exercise recovery. Use `tokyo-alpha` / `v4.1flash` and marker prompts constrained to zero tools. Verify exact removed marker and retained-prefix marker through model response and transcript, FTS search (`old=0`, `new=1`), UI reload, and fail-closed unsupported-version behavior. Include a backup-restore negative control and retain original source hashes unchanged. Capture redacted machine-readable readings and receipts. This edits agy's local private storage through a separately named write owner/service, never the read-only transcript reader. Editing chat history is not a workspace/file rewind and default behavior must not roll back workspace files. FTS/search consistency is a hard success gate before success. Subagent semantics preserve history before the edited user step and remove only child/reference records in the truncated tail, never all subagents as a blanket fork bypass. Version/schema gating, backup/restore, and close/reopen or cross-process reload are production safety requirements; initially support measured agy version 1.5.30 only. Never use `/tmp` probe scripts as product implementation.

<!-- dedup-ref --> Related prior tasks `agy-dsh-edit-anchor-readiness`, `gap-agy-edit-first-message`, `gap-agy-edit-fork-projection`, `gap-agy-edit-fork-frontend`, and `chat-edit-as-new-fallback` are already done and distinct: feasibility, first-message detachment, fork projection, frontend integration, and as-new behavior do not provide real acceptance for direct private-store truncation, FTS consistency, and cross-process recovery. `gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group` only mentions `playwright.config.ts` in prose and has no declared Touches overlap; it is the distinct voice fixture-directory mechanism, not a peer or duplicate. Granularity advice: e2e/Playwright configuration files have `peers=[]`.

## Plan
1. Gate `agy --version` at 1.5.30 and copy the measured ordinary checkpointed and subagent/checkpoint shapes into isolated data roots. Record each original source hash before copying and never open originals for mutation.
2. For each isolated sample, run two sequential marker edits through the real app/adaptor and separately named storage writer, requiring exact retained-prefix behavior, removal of target and suffix from all storage surfaces, FTS old/new query counts, summary/step agreement, and successful UI reload.
3. Between the two edits in each sample, terminate and recreate only that isolated ACP connection, reload the edited session, and verify that transaction state and model/mode recover without involving other processes or user sessions. Use `tokyo-alpha`/`v4.1flash`; each marker prompt must complete with `end_turn` and zero tool calls.
4. Run the unsupported-version fail-closed arm and backup/restore negative control. Recompute original source hashes and verify they are unchanged; collect redacted, repository-relative evidence only.
5. Register the e2e spec and required test-server/e2e configuration and duration ledger entries so the acceptance path is actually selected and measured. Do not create workspace rollback behavior.

## AC
- [ ] An `agy --version` receipt proves version `1.5.30` is admitted and a synthetic unsupported version is rejected before mutation; the ordinary checkpointed and subagent/checkpoint samples are isolated copies with recorded before-copy SHA-256 values, and the originals' after-run hashes equal their before-run hashes.
- [ ] The two isolated samples each complete two sequential product-path edits; all four replacement prompts end with `end_turn`, use model `v4.1flash`, and record zero tool calls. Between edits per sample, only that isolated ACP connection is terminated/recreated and a fresh load recovers the session and index.
- [ ] After each edit, database integrity passes, SQLite step numbers are unique and increasing, the old marker is absent from `.db` steps, root transcript, byte chunks, summary, and FTS, and the replacement marker occurs exactly once in the app reader and FTS search (`old=0`, `new=1`).
- [ ] Ordinary and subagent fixtures prove retained-prefix marker presence and exact target/suffix removal; pre-target subagent history remains while only child/reference records in the truncated tail are removed. UI reload displays the same replacement and retained-prefix state as storage and search.
- [ ] Backup restore negative control reconstructs the exact pre-edit storage hashes and searchable text; failure/unsupported-version paths do not send a prompt or claim success. No workspace files are restored or changed by history editing.
- [ ] `npx playwright test e2e/agy-direct-edit-resend.spec.ts` exits 0 with both sample types, sequential edits, reconnect/reload, FTS/search and UI assertions; configuration selection includes the spec and `scripts/suite-duration-baseline.tsv` records the registered server/e2e test durations.

## DoD
Operate the shipped product path in an isolated application/runtime with ordinary checkpointed and subagent/checkpoint copies, two sequential edits per sample, and isolated ACP reconnect/reload between edits. Attach repository-relative evidence at `docs/evidence/agy-direct-edit-real-acceptance/README.md` plus redacted machine-readable readings/receipts under that directory. Evidence must show version gate, before/after source hashes, all four `end_turn`/`v4.1flash`/zero-tool runs, DB integrity and increasing unique steps, old/new presence across SQLite/root/chunks/summary/FTS/app reader, subagent retained-prefix semantics, UI reload, and backup-restore negative control. Include the Playwright test-server/configuration and duration-ledger registration. No secrets, absolute user-home paths, or production data may appear in evidence; fixtures and unit tests alone are insufficient.

## Touches
- tasks/gap-agy-direct-edit-real-acceptance.md
- e2e/agy-direct-edit-resend.spec.ts (new)
- playwright.config.ts
- docs/evidence/agy-direct-edit-real-acceptance/README.md (new)
- docs/evidence/agy-direct-edit-real-acceptance/readings.json (new)
- scripts/suite-duration-baseline.tsv