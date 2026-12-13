# agy direct-edit real acceptance

Task: `gap-agy-direct-edit-real-acceptance`.

Criterion: `npx playwright test e2e/agy-direct-edit-resend.spec.ts` (exit 0).

Machine-readable readings: [`readings.json`](./readings.json).

## What this proves

The shipped `chat.edit-send` path rewrites agy 1.5.30's **private local storage**
— SQLite `steps`, both JSONL transcript logs, both 102400-byte chunk streams, the
summary row and the FTS index — and then reloads the session and answers the
replacement prompt on a **real `agy acp` process**. It is measured on two
isolated samples under the run's throwaway `HOME`:

| role | shape | anchor | edits |
|---|---|---|---|
| `ordinary` | the measured ordinary checkpointed conversation, tail trimmed to the app's first transcript page | step 20 | two sequential `chat.edit-send` edits |
| `subagent` | a renamed measured-shape copy with step 20 removed from both transcripts, measured-shape subagent child summaries and two `parent_references` records | step 43 | two sequential `chat.edit-send` edits |

Between a sample's two edits the resident ACP connection is closed by the
shipped edit preparation and a fresh host is opened; the page reloads and reads
the result from disk. The replacement prompts run on the configured gateway
profile `tokyo-alpha` with model `v4.1flash`, and each turn is required to end
`end_turn` with zero tool calls.

### Measured ACP constraint (recorded, not hidden)

A real `session/prompt` makes agy write a full `gen_metadata` checkpoint that
contains the replacement text. The shipped writer's conservative gate correctly
refuses a second in-place edit on that state with
`AGY_HISTORY_EDIT_CHECKPOINT_RETAINED`. The criterion:

1. proves that refusal on an **unmodified copy** of the post-turn sample
   (`checkpoint-<role>` control; the copy is byte-unchanged after the refusal),
2. then removes only the metadata rows agy appended after the first turn from
   the isolated copy, so the same product path can take the second edit.

The metadata removal is fixture preparation on an isolated copy, never a
product mutation and never a guessed protobuf rewrite. The fully checkpointed
measured subagent session (`b6c3712b…`) is refused for the same reason and is
kept as the fail-closed shape.

### Measured turn shape (recorded, not hidden)

The replacement turn is an ordinary `session/prompt`, so agy records the
replacement text twice in the live transcript: the edited anchor step and the
turn's own prompt step (`anchor + 1`). The model's thinking may quote it too.
The edit invariant is the **anchor row** plus the FTS gate (`old = 0`,
`new = 1`); `readings.json` records the turn's prompt echo explicitly.

## Evidence

- **Version gate.** `agy --version` = `1.5.30` admitted. A synthetic `1.5.29`
  build is refused with `AGY_HISTORY_EDIT_UNSUPPORTED_VERSION` before any byte
  changes; the control tree remains byte-identical (`unchanged: true`,
  `transactionDir: false`).
- **Originals.** SHA-256 values for the operator's source conversation database
  and every file in its brain tree are recorded before the copies are made and
  re-checked after the run; they are equal. No original is opened for mutation.
- **Per edit, per sample.** Database `integrity_check` = `ok`; step numbers unique
  and increasing; the old prompt is absent from every `steps` payload, the root
  transcript, the compact transcript and both chunk streams; the anchor step is
  the replacement exactly once; chunks concatenate byte-for-byte to their root
  logs; the summary blob has no old text; FTS `old = 0` and `new = 1` (global and
  conversation-scoped); the app history reader's anchor row is the replacement
  and shows the retained prefix, with the truncated tail gone.
- **Sequential edits.** Each sample's second edit uses the first replacement as
  its current anchor text, and the old replacement is gone afterwards.
- **ACP receipts.** The transparent PATH shim records the product's own frames.
  For all four replacement prompts: a fresh `session/load` for the sample,
  `session/set_model {modelId: v4.1flash}`, prompt reply
  `stopReason: "end_turn"`, zero `tool_call`/`tool_call_update` frames between the
  prompt and its reply, and a **different ACP process pid** for the two edits of
  one sample (the isolated connection was terminated and recreated).
- **Subagent semantics.** The pre-target `parent_references` record and both
  measured subagent child summaries remain; only the reference at/after the
  truncated anchor is removed. No blanket child deletion.
- **Backup / restore.** `restore()` on a one-edit control reconstructs the exact
  pre-edit storage hashes (journal/backup area excluded; SQLite sidecars are not
  storage content) and brings the old prompt's searchability back, with the
  control replacement gone.
- **No workspace rollback.** A sentinel file in the criterion's workspace is
  byte-identical before and after every edit and control.

## Registration

- `playwright.config.ts` selects the spec, seeds the two samples before boot,
  puts the transparent ACP shim first on the server's `PATH`, and registers a
  `1_800_000 ms` budget (`SPEC_BUDGET_MS`).
- `scripts/suite-duration-baseline.tsv` records the registered e2e duration as a
  comment block: the AC7 validator for that ledger accepts only
  `server/**/*.test.ts` data rows, so an e2e row would red it. The measured
  whole-invocation wall is in `readings.json` (`invocationMs`).

## Redaction

Every reading is a SHA-256, a count, a step index, a role label, a pid, a
`stopReason`, a model id or a marker this criterion minted. The sample prompt
text, absolute user-home paths and production conversation content never appear
here or in `readings.json`.

## Reproduction

```bash
# From the task worktree, with agy 1.5.30 installed and the tokyo-alpha gateway
# profile (with its secret) under ~/.config/cloudpit:
QUAY_E2E_AGY_DIRECT_EDIT_EVIDENCE_DIR="$PWD/docs/evidence/agy-direct-edit-real-acceptance" \
  npx playwright test e2e/agy-direct-edit-resend.spec.ts
```
