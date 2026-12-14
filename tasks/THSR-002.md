---
id: THSR-002
title: "Task-history report: structured semantic generation"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-001
goal_ac: AC-501
---
## Proposal

Add the structured semantic generation stage over the immutable snapshot and mechanical baseline produced by THSR-001. The generator must be fully automatic for a project run, use an explicitly configured and recorded model/provider, and emit strict versioned JSON rather than prose-only summaries. It must compare what semantic interpretation adds or conflicts with, while never changing mechanical facts or task state.

## Plan

Define prompt and report schema versions, deterministic task batching, and a global theme/timeline synthesis pass. Include model/provider identity, snapshot hash, prompt/schema versions, and raw model response in the run record. Generate themes with task membership and evidence references, developments as expectation/evidence/interpretation/current-boundary events, open-item categories, and a comparison against the mechanical baseline. Replay only the frozen manifest; add experiment fixtures for theme aggregation, Agent Teams evolution, 429 unknown, and done-versus-domain-completion boundary. Keep citation validation and Cockpit presentation in later stages.

## AC

- [x] A frozen manifest alone is sufficient input; generation does not query live tasks or require a human to select task IDs.
- [x] Output conforms to a versioned strict JSON schema and records provider/model, prompt/schema versions, and snapshot hash.
- [x] Reports include themes, developments, open items, and semantic-vs-mechanical comparison while leaving mechanical status/dependency facts untouched.
- [x] Fixed experiment cases keep the 429 probe unknown/pending verification and distinguish task done from broader domain completion.

## DoD

Run the generator on the frozen materials from THSR-001 and attach the JSON report plus raw model output/config provenance. Demonstrate a complete unattended invocation from manifest to report and a replay with the same manifest; record any model-dependent variation rather than claiming semantic determinism. Run focused schema and fixture tests. No task mutation, evidence adjudication subsystem, or Cockpit UI is included.

## Evidence

Worktree `task/THSR-002`, cut from develop `e548d27fd`. Implementation commit records the semantic generation stage. Frozen inputs: THSR-001 `docs/evidence/THSR-001/{manifest,baseline}.json` + `scripts/__fixtures__/task-history/frozen-10/`; committed evidence: `docs/evidence/THSR-002/{README.md,frozen-input.json,config.json,report.json,run-record.json,goal-gate.json}` (no worktree-absolute paths).

1. Freeze: `node scripts/task-history-report.mjs freeze --snapshot docs/evidence/THSR-001/manifest.json --baseline docs/evidence/THSR-001/baseline.json --tasks-dir scripts/__fixtures__/task-history/frozen-10/tasks --out docs/evidence/THSR-002/frozen-input.json` → `inputHash=sha256:6151aab89905fac2ba45a42286e6abdd3a5d52738322c4e647308c5c91092a7c`, `snapshotHash=sha256:ee9e543cfb4a6ab478e4d8b82adc7853c053bb3538cb6930120d50c82cb743e0`, `taskCount=11`. `freeze` is the only step that reads task files (and verifies each content hash); `generate` reads only the frozen input — the focused test deletes the frozen task directory and still generates.
2. Unattended generation: `node scripts/task-history-report.mjs generate --input docs/evidence/THSR-002/frozen-input.json --settings docs/evidence/THSR-002/config.json --out-dir docs/evidence/THSR-002 --now 2026-12-14T00:00:00Z` → `reportHash=sha256:b58e9f7f9c00bdffa73170cfb47ebbe30411beb0790411b8e77698107db9af52`, `themeCount=6`, `developmentCount=11`, `openItemCount=4`; report records `provider={id:recorded-fixture,model:fixture:task-history-semantic-v1}`, `promptVersion=task-history-semantic-prompt/v1`, `schemaVersion=1.0.0`, snapshot/input hashes; run record carries every raw provider response (3 extraction batches + 1 synthesis pass).
3. Strict schema: `node scripts/task-history-report.mjs validate --report docs/evidence/THSR-002/report.json --json` → `{"ok":true,"errors":[]}` against `scripts/task-history-report.schema.json` (`additionalProperties:false` throughout). Focused schema arms reject missing `provider`, an extra property, a bad `domainCompletion`, and a malformed hash.
4. Replay: `node scripts/task-history-report.mjs replay --input docs/evidence/THSR-002/frozen-input.json --run-record docs/evidence/THSR-002/run-record.json --out /tmp/thsr002-replay.json` then `cmp` → byte-identical. Model-dependent variation is recorded, not hidden: variant `b` changes `reportHash` while `mechanicalFactsHash` is unchanged; variant `conflict` has the model claim `done` for the needs-human task and the report records a `mechanical-wins` conflict while the mechanical status stays `needs-human`.
5. Mechanical facts untouched: `report.mechanicalBaseline` is byte-identical to `docs/evidence/THSR-001/baseline.json`; every `taskSemantics[].status`/`dependsOn`/`labels` equals the frozen snapshot; `semanticVsMechanical` carries 3 agreements / 3 additions / 0 baseline conflicts.
6. Fixed experiment cases: open item `open-9c88205f707f` is `unknown-verification` / `pending-verification` (reason `quota-429`) for `codebuddy-agent-teams-process-wake-unattended`, which stays `needs-human` — never done, never failed. `codebuddy-agent-teams-observation-unattended` is `status:done` while its development `currentBoundary` records that process-initiated wake remains not-evaluated, so the Agent Teams **domain** is `incomplete`: task done and domain completion are reported separately.
7. Goal gate: `node scripts/task-history-goal-gate.mjs --ac AC-501 --json --out docs/evidence/THSR-002/goal-gate.json` → `status=supported`, `supported=true`, `schemaValid=true`, `reproducedReportHash==committedReportHash`, `replayByteIdentical=true`, `mechanicalFactsUntouched=true`, focused tests exit 0. No-arg aggregate exits 1 with AC-502/AC-503 `not-evaluated` (THSR-003/THSR-004 pending) — fail-closed, never a false pass.
8. Focused tests: `node --test scripts/task-history-report.test.mjs` → 15 tests / 15 pass (frozen-manifest-alone, strict schema, provenance, themes/developments/open items/comparison, mechanical facts, conflict resolution, 429 fixed case, done-vs-domain, replay determinism, model-dependent variation, read-only, CLI chain, goal gate); `node --test scripts/task-history-snapshot.test.mjs` → 7 pass (THSR-001 unchanged). Static: `npx tsc --noEmit -p scripts/tsconfig.json` exit 0; `npx oxlint scripts/` exit 0.
9. Read-only proof: `sha256sum scripts/__fixtures__/task-history/frozen-10/tasks/*.md` before/after generation → `diff` empty; the automated `hashTree` arm asserts the same. Generation writes only the caller-named report/run-record outputs.
10. Scope boundary: no task mutation, no citation adjudication/judgment records (THSR-003), no Cockpit UI (THSR-004). This evidence uses the recorded fixture provider so the frozen experiment cases reproduce offline; a production run points `provider.command` at a real model CLI and the same report/run-record contract records its identity and raw responses.

该轴仍暗,理由:本任务只新增离线可重放的语义报告生成/重放 CLI 与 goal gate，不改 provider 运行时调用面或 goal 判据，因此不产生可量化的 L_D/L_G 深轴读数。

## Touches

- tasks/THSR-002.md
- scripts/task-history-report.mjs (new)
- scripts/task-history-report.schema.json (new)
- scripts/task-history-report.test.mjs (new)
- scripts/task-history-goal-gate.mjs (new)
- scripts/__fixtures__/task-history/recorded-model/ (new)
- config/task-history-report.settings.example.json (new)
- docs/evidence/THSR-002/ (new)
