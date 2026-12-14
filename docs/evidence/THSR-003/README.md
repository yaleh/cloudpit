# THSR-003 — claim/evidence validation and open judgment records

This stage sits between the semantic report (THSR-002) and any presentation (THSR-004). It does two
things and refuses a third:

1. **Mechanically validates** a semantic report against the frozen input it was generated from:
   strict report schema, task identity, section/line locators, excerpt hashes, mechanical-field
   agreement (status / labels / explicit dependencies / baseline hash / report hash) and snapshot
   completeness.
2. **Records interpretive ambiguity** as durable, versioned **open judgments** instead of letting the
   model resolve it silently: ambiguous theme boundaries/relationships, completion scope, ownership,
   evidence conflicts, insufficient evidence, invalid citations, unorderable time, truncation,
   incomplete reads and explicitly pending verification.
3. **Never writes the Quay task store.** The only writes are the caller-named validation document
   and (optionally) a judgment store. The focused test and the AC-502 gate hash the real `tasks/`
   tree before and after to prove it byte-for-byte.

## Files

| File | Role |
| --- | --- |
| `scripts/task-history-judgments.mjs` | Neutral judgment record/store core: stable ids, store I/O, scope/expiry selection, prior-decision summaries. |
| `scripts/task-history-validation.mjs` | The validator + judgment builder, with `validate`, `cases`, `replay` and `prior` verbs. |
| `scripts/task-history-validation.test.mjs` | Focused positive + adversarial suite (16 tests). |
| `scripts/__fixtures__/task-history/validation/cases.json` | Positive expectation + 14 adversarial cases, one per rule. |
| `scripts/task-history-report.mjs` | Adds `generate --judgments <store>`: a later run consumes only in-scope, non-expired prior decisions and records them under `priorAdjudications`. |
| `scripts/task-history-report.schema.json` | Optional `priorAdjudications` definition. |
| `scripts/task-history-goal-gate.mjs` | `--ac AC-502` stage (fails closed when the validator, tests or evidence are missing). |

## Reproduce

```bash
# positive validation + judgment persistence
node scripts/task-history-validation.mjs validate \
  --input docs/evidence/THSR-002/frozen-input.json \
  --report docs/evidence/THSR-002/report.json \
  --store docs/evidence/THSR-003/judgments.json \
  --out docs/evidence/THSR-003/validation-result.json \
  --now 2026-12-14T00:00:00.000Z

# positive + adversarial machine-readable results, one entry per rule
node scripts/task-history-validation.mjs cases \
  --input docs/evidence/THSR-002/frozen-input.json \
  --report docs/evidence/THSR-002/report.json \
  --cases scripts/__fixtures__/task-history/validation/cases.json \
  --out docs/evidence/THSR-003/adversarial-results.json \
  --now 2026-12-14T00:00:00.000Z

# stable ids + scope/expiry selection
node scripts/task-history-validation.mjs replay \
  --input docs/evidence/THSR-002/frozen-input.json \
  --report docs/evidence/THSR-002/report.json \
  --store docs/evidence/THSR-003/judgments.json \
  --out docs/evidence/THSR-003/replay-result.json \
  --now 2026-12-14T00:00:00.000Z

# focused suite and the AC-502 gate
node --test scripts/task-history-validation.test.mjs
node scripts/task-history-goal-gate.mjs --ac AC-502 --json --out docs/evidence/THSR-003/goal-gate.json
```

## Results (fixed `--now 2026-12-14T00:00:00.000Z`)

- Report hash: `sha256:b58e9f7f9c00bdffa73170cfb47ebbe30411beb0790411b8e77698107db9af52` (the committed
  THSR-002 report).
- Mechanical checks: schema / taskIdentity / locator / excerptHash / mechanicalAgreement /
  snapshotCompleteness all `ok`; `mechanicalOk=true`, `inputComplete=true`.
- Citations: **49**, all `supported` (they resolve to the frozen task text and match its excerpt
  hash).
- Open judgments: **4** (stable ids):
  - `judgment-5ad2975c835884a6` — `uncertain-input` (needs-human process-wake task),
  - `judgment-8afaedb0a8274991` — `uncertain-input` (429 / pending verification),
  - `judgment-8b6b53a258dcd080` — `unorderable-time` (no history timestamp),
  - `judgment-c4bea29253099869` — `completion-scope` (task done, broader domain unfinished).
  Every record carries ≥2 candidate interpretations with positive/negative evidence and a scope and
  expiry.
- Adversarial suite: **15/15** (`positive` + 14 cases) `allOk=true`; each case names the rule under
  test. Covered rules: schema, task identity, locator (missing + drift), excerpt hash, mechanical
  status conflict, dependency conflict, incomplete/truncated input, ambiguous theme,
  ownership, completion scope, insufficient evidence, evidence conflict, unorderable time.
- Replay: `stableJudgmentIds=true`; only in-scope, non-expired decisions are selected. The AC-502
  gate additionally builds one in-scope, one time-expired and one out-of-scope decision and asserts
  the expired/out-of-scope ones are excluded with reasons `expired` / `out-of-scope`.
- Read-only: `tasks/` byte-for-byte unchanged across validation and judgment persistence.
- Scope boundary: no Cockpit UI, no task-state writer, no model call in this stage.

ADR-007 dark-axis note (recorded in the task body, not here): this stage adds validation and
judgment records, not a provider runtime or goal criterion, so it produces no quantifiable
`L_D`/`L_G` deep-axis reading.
