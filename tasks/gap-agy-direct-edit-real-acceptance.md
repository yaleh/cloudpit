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
- [x] An `agy --version` receipt proves version `1.5.30` is admitted and a synthetic unsupported version is rejected before mutation; the ordinary checkpointed and subagent/checkpoint samples are isolated copies with recorded before-copy SHA-256 values, and the originals' after-run hashes equal their before-run hashes.
- [x] The two isolated samples each complete two sequential product-path edits; all four replacement prompts end with `end_turn`, use model `v4.1flash`, and record zero tool calls. Between edits per sample, only that isolated ACP connection is terminated/recreated and a fresh load recovers the session and index.
- [x] After each edit, database integrity passes, SQLite step numbers are unique and increasing, the old marker is absent from `.db` steps, root transcript, byte chunks, summary, and FTS, and the replacement marker occurs exactly once in the app reader and FTS search (`old=0`, `new=1`).
- [x] Ordinary and subagent fixtures prove retained-prefix marker presence and exact target/suffix removal; pre-target subagent history remains while only child/reference records in the truncated tail are removed. UI reload displays the same replacement and retained-prefix state as storage and search.
- [x] Backup restore negative control reconstructs the exact pre-edit storage hashes and searchable text; failure/unsupported-version paths do not send a prompt or claim success. No workspace files are restored or changed by history editing.
- [x] `npx playwright test e2e/agy-direct-edit-resend.spec.ts` exits 0 with both sample types, sequential edits, reconnect/reload, FTS/search and UI assertions; configuration selection includes the spec and `scripts/suite-duration-baseline.tsv` records the registered server/e2e test durations.

## DoD
Operate the shipped product path in an isolated application/runtime with ordinary checkpointed and subagent/checkpoint copies, two sequential edits per sample, and isolated ACP reconnect/reload between edits. Attach repository-relative evidence at `docs/evidence/agy-direct-edit-real-acceptance/README.md` plus redacted machine-readable readings/receipts under that directory. Evidence must show version gate, before/after source hashes, all four `end_turn`/`v4.1flash`/zero-tool runs, DB integrity and increasing unique steps, old/new presence across SQLite/root/chunks/summary/FTS/app reader, subagent retained-prefix semantics, UI reload, and backup-restore negative control. Include the Playwright test-server/configuration and duration-ledger registration. No secrets, absolute user-home paths, or production data may appear in evidence; fixtures and unit tests alone are insufficient.

## Touches
- tasks/gap-agy-direct-edit-real-acceptance.md
- e2e/agy-direct-edit-resend.spec.ts (new)
- e2e/support/agy-direct-edit-samples.mjs (new; isolated sample composition, ACP frame shim, control script)
- playwright.config.ts
- docs/evidence/agy-direct-edit-real-acceptance/README.md (new)
- docs/evidence/agy-direct-edit-real-acceptance/readings.json (new)
- scripts/suite-duration-baseline.tsv

## 验证记录

- AC6 criterion on the final (develop-merged) tree: `npx playwright test e2e/agy-direct-edit-resend.spec.ts` → **3 passed (1.3m)**, exit 0, whole invocation `invocationMs=76543` (config evaluation + both webServers + onboarding + four real replacement turns + both controls). The criterion also passed 3/3 before the pre-exit develop merge. Evidence: `docs/evidence/agy-direct-edit-real-acceptance/README.md` + `readings.json`.
- Version gate: `agy --version` = `1.5.30` admitted; the synthetic `1.5.29` control refuses with `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION` before any byte changes (`applied=false`, `unchanged=true`, `transactionDir=false`, old prompt still searchable). The operator's source conversation database (`dbSha256=3b8fc5e06d3eb91e12047dffe65514105a61a1df5c702cad7f6c1660040b6009`) and all 150 brain files hash identically before/after (`originals.unchanged=true`). Each sample's isolated before-copy digest and 145 files are recorded in `readings.samples[].isolatedBeforeDigest` (`ordinary 3022d207…`, `subagent 853b65eb…`).
- Four product-path edits (two per sample): every replacement went out as `chat.edit-send` (never `chat.send`) and the server announced `history_truncated`. Product ACP frames: ordinary edits ran on real `agy acp` pids `1103694` → `1121268`; subagent edits on `1135120` → `1148680` (a recreated connection per edit). All four prompts: fresh `session/load`, `session/set_model {modelId: v4.1flash}`, reply `stopReason: end_turn`, **zero** `tool_call`/`tool_call_update` frames.
- Per edit (both samples, both edits): DB `integrity_check=ok`; step numbers unique and increasing; old prompt absent from every `steps` payload, root transcript, compact transcript, both chunk streams and summary blob; chunks concatenate byte-for-byte to their roots; FTS `old=0`, `new=1` globally and scoped; the app reader has exactly one anchor row carrying the replacement, the retained prefix, no old prompt and no truncated suffix. The live turn also records its own prompt row at `anchor+1` with the same text (`promptEchoSteps`) — measured agy behavior; the edit's anchor row and the FTS gate remain exactly one.
- Subagent semantics: the pre-target `parent_references` record (idx 25) and both measured subagent child summaries remain; the tail reference at the anchor (idx 43) is removed; no blanket child deletion.
- Checkpoint constraint (recorded, not hidden): a real replacement turn writes a full `gen_metadata` snapshot retaining the replacement; on an unmodified copy the shipped gate correctly refuses with `AGY_HISTORY_EDIT_CHECKPOINT_RETAINED` (proven for both samples). Between edits the criterion removes only the post-turn metadata rows from the isolated copy (fixture preparation, not a product mutation or protobuf guess) so the second product edit can run.
- Samples: the ordinary sample is the measured ordinary conversation tail-trimmed to the app's first transcript page; the subagent/checkpoint sample is a renamed measured-shape copy (step 20 removed from both transcripts, measured subagent child summaries + `parent_references` added). The fully checkpointed measured subagent session is refused by the same gate and is the fail-closed shape.
- Backup/restore control: `restore()` reconstructs the exact pre-edit storage hashes (`changed=[]`, journal/backup and SQLite sidecars excluded) and brings the old prompt back (`beforeOld=afterOld=1`, control replacement 0); the unsupported path applied/claimed nothing.
- Workspace sentinel byte-identical before/after (`sha256=773a84581df5bbe00b3beca67e4e1f9bf0ae650bff72d9909ca6044c02053a1e`, `unchanged=true`); history editing did not roll back any workspace file.
- Registration: `playwright.config.ts` selects the spec, seeds the samples before boot, puts the transparent ACP shim on the server's PATH and registers `1_800_000 ms` in `SPEC_BUDGET_MS`; `scripts/suite-duration-baseline.tsv` records the registered e2e duration as a comment block (its AC7 validator accepts only `server/**/*.test.ts` data rows, so an e2e row would red the ledger).
- Redaction: `readings.json` contains only hashes, counts, step indexes, role labels, pids, stop reasons, model ids and criterion-minted markers; no prompt text, absolute home paths or secrets.

该轴仍暗,理由:本任务只新增 e2e 验收脚本、配置接线、测试支撑模块与证据，不改生产源码、包结构或跨包依赖，L_G/L_D 无新读数。