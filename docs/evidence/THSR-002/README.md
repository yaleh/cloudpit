# THSR-002 evidence — structured semantic generation

Stage 2 of GOAL-061: the structured semantic generation stage over the frozen THSR-001 snapshot
and mechanical baseline. It batches the frozen tasks deterministically, runs an explicitly
configured and recorded model/provider adapter, validates a versioned strict JSON report, and
compares the semantic interpretation against the mechanical baseline without ever changing
status/dependency facts. No task-state writer, no evidence adjudication (THSR-003), and no
Cockpit UI (THSR-004) is part of this evidence.

## Artifacts

| file | what |
|---|---|
| `frozen-input.json` | self-contained `task-history-report-input/v1` manifest: the THSR-001 snapshot + baseline verbatim + normalized frozen task sections and their content hashes |
| `config.json` | `task-history-report-settings/v1` provider/settings document recorded in the run |
| `report.json` | the strict `task-history-semantic-report/v1` report |
| `run-record.json` | `task-history-report-run/v1`: provider/model identity, prompt/schema versions, snapshot hash and every raw provider response |
| `goal-gate.json` | output of `node scripts/task-history-goal-gate.mjs --ac AC-501 --json --out …` |
| `README.md` | this document |

Inputs: the frozen materials from THSR-001 (`scripts/__fixtures__/task-history/frozen-10/`,
`docs/evidence/THSR-001/{manifest,baseline}.json`). The ten comparison roots plus the explicit
`depends_on` closure (11 tasks) are exactly THSR-001's frozen set.

## Command 1 — freeze the self-contained input manifest

```sh
node scripts/task-history-report.mjs freeze \
  --snapshot docs/evidence/THSR-001/manifest.json \
  --baseline docs/evidence/THSR-001/baseline.json \
  --tasks-dir scripts/__fixtures__/task-history/frozen-10/tasks \
  --out docs/evidence/THSR-002/frozen-input.json
```

Output (verbatim):

```json
{
  "inputPath": "docs/evidence/THSR-002/frozen-input.json",
  "inputHash": "sha256:6151aab89905fac2ba45a42286e6abdd3a5d52738322c4e647308c5c91092a7c",
  "snapshotHash": "sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0",
  "taskCount": 11
}
```

`freeze` is the only step that reads task files; it verifies every file's content hash against
the THSR-001 snapshot before embedding it. `generate` reads only `frozen-input.json` — the
focused test deletes the frozen task directory and still generates, which is AC1.

## Command 2 — complete unattended generation (manifest → report)

```sh
node scripts/task-history-report.mjs generate \
  --input docs/evidence/THSR-002/frozen-input.json \
  --settings docs/evidence/THSR-002/config.json \
  --out-dir docs/evidence/THSR-002 \
  --now 2026-12-14T00:00:00Z
```

Output (verbatim, abbreviated provider block):

```json
{
  "reportPath": "docs/evidence/THSR-002/report.json",
  "runRecordPath": "docs/evidence/THSR-002/run-record.json",
  "reportHash": "sha256:b58e9f7f9c00bdffa73170cfb47ebbe30411beb0790411b8e77698107db9af52",
  "snapshotHash": "sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0",
  "provider": { "id": "recorded-fixture", "kind": "command", "model": "fixture:task-history-semantic-v1" },
  "themeCount": 6,
  "developmentCount": 11,
  "openItemCount": 4
}
```

The report records `provider.id`, `provider.model`, `promptVersion`
(`task-history-semantic-prompt/v1`), `schemaVersion` (`1.0.0`), `snapshotHash` and `inputHash`.
`determinism.semantic` is `model-dependent`: the semantic prose depends on the model, and the
run record keeps every raw response so variation is observable rather than papered over. Replay
from the recorded responses is the deterministic path.

## Command 3 — replay (no model call)

```sh
node scripts/task-history-report.mjs replay \
  --input docs/evidence/THSR-002/frozen-input.json \
  --run-record docs/evidence/THSR-002/run-record.json \
  --out /tmp/thsr002-replay.json
cmp docs/evidence/THSR-002/report.json /tmp/thsr002-replay.json
```

Reading: `reproduced true`, `cmp` exit 0 — **byte-identical**. The replay test additionally
renames the frozen task directory away before generating, proving no live task read.

## Command 4 — strict schema validation

```sh
node scripts/task-history-report.mjs validate --report docs/evidence/THSR-002/report.json --json
```

Reading: `{"ok": true, "errors": []}`. The schema is
`scripts/task-history-report.schema.json` (`additionalProperties: false` everywhere, versioned
`$id`).

## Command 5 — goal gate (AC-501)

```sh
node scripts/task-history-goal-gate.mjs --ac AC-501 --json --out docs/evidence/THSR-002/goal-gate.json
```

The gate fails closed on absent implementation/evidence, re-generates from the frozen input,
replays, validates the strict schema, and re-checks AC4's fixed cases and the mechanical-facts
invariant. Exit 0 = supported.

## Readings

**Semantic report** — 6 themes, 11 developments, 4 open items, 3 agreements / 3 additions /
0 conflicts (baseline variant):

| theme | domain | alignment | members |
|---|---|---|---|
| `codebuddy-agent-teams` | incomplete | agrees (label `codebuddy`) | default-off, observation, process-wake |
| `codebuddy-model-catalog` | complete | adds | models-json-ui |
| `dsh-artifact-lifecycle` | complete | agrees (label `dsh`) | profile-endpoint, prompt-ceiling, timeout-cancel |
| `agy-permission-model` | complete | adds | permission-bypass |
| `architecture-observability` | complete | adds | staging-project-root |
| `transcript-history-ui` | complete | agrees (label `feature`) | older-history-bar, unified-session-address |

**Fixed experiment case — 429 unknown:** open item `open-9c88205f707f`
(`unknown-verification`, `pending-verification`, reason `quota-429`) for
`codebuddy-agent-teams-process-wake-unattended`. The task stays `needs-human`; it is never
presented as done or failed.

**Fixed experiment case — task done vs domain completion:** `codebuddy-agent-teams-observation-unattended`
is `status: "done"`, while its development `currentBoundary` records that process-initiated wake
remains not-evaluated and the Agent Teams **domain** is `incomplete`. A done task and a complete
domain are therefore separately reported.

**Mechanical facts untouched:** `report.mechanicalBaseline` is byte-identical to
`docs/evidence/THSR-001/baseline.json`; `mechanicalFactsHash` = `sha256` of its canonical JSON;
every `taskSemantics[].status`/`dependsOn`/`labels` equals the frozen snapshot. A model claim
that contradicts the frozen status (the `conflict` variant) is recorded under
`semanticVsMechanical.conflicts` with `resolution: "mechanical-wins"` and the mechanical value
is what the report carries.

**Model-dependent variation:** the `b` variant changes theme summaries/interpretations
(`reportHash` differs) while `mechanicalFactsHash` is unchanged — the report declares semantic
content model-dependent rather than claiming semantic determinism.

## Focused tests

```sh
node --test scripts/task-history-report.test.mjs
```

Result: **15 tests / 15 pass** (when the goal gate re-runs this file, its two gate
arms skip themselves, so that nested run is 13 pass + 2 skipped) — frozen-manifest-alone,
strict schema (missing/extra/mis-typed), provenance, themes/developments/open items/comparison,
mechanical facts, conflict resolution, 429 fixed case, done-vs-domain boundary, replay
determinism, model-dependent variation, read-only, CLI chain, goal gate.

```sh
npx tsc --noEmit -p scripts/tsconfig.json   # exit 0
npx oxlint scripts/task-history-report.mjs scripts/task-history-report.test.mjs scripts/task-history-goal-gate.mjs scripts/__fixtures__/task-history/recorded-model/provider.mjs  # exit 0
```

## Read-only proof

`sha256sum scripts/__fixtures__/task-history/frozen-10/tasks/*.md` is captured before and after
generation; `diff` is empty. The test arm `the frozen task source is byte-for-byte unchanged by
generation` asserts the same per-file hash. Generation writes only the caller-named
report/run-record outputs.

## Scope boundary

No model is queried live by this evidence: the committed run uses the recorded fixture provider
so the frozen experiment cases reproduce offline. A production run sets `provider.command` to a
real model CLI; the adapter contract (JSON prompt on stdin, JSON response on stdout) and the
recorded provider/model identity are unchanged. Citation validation / judgment records (THSR-003)
and the Cockpit presentation (THSR-004) are later stages; evidence references are emitted with
their frozen excerpt hashes but not adjudicated here.

该轴仍暗,理由:本任务只新增离线可重放的语义报告生成/重放 CLI 与 goal gate，不改 provider 运行时调用面或 goal 判据，因此不产生可量化的 L_D/L_G 深轴读数。
