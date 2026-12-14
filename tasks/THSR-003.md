---
id: THSR-003
title: "Task-history report: validate claims and record judgments"
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - THSR-001
  - THSR-002
goal_ac: AC-502
---
## Proposal

Add deterministic claim/evidence validation and durable human-judgment records for semantic reports. Validation must separate mechanical checks, such as schema validity and whether a cited excerpt hash matches, from the inherently interpretive question of whether the evidence supports the claim. Unresolved high-impact ambiguity is retained as an explicit open judgment rather than silently resolved by the model.

## Plan

Build validators for report schema, task identity, section/line locator, excerpt hash, mechanical-field agreement, and snapshot completeness. Define stable judgment IDs and a versioned record containing the question, candidate interpretations, positive and negative evidence, impacted claims/themes, scope, status, and creation trigger. Add rules for mutually exclusive theme boundaries/relationships, status-versus-DoD disagreement, unorderable time, invalid citation, truncation, and explicit model uncertainty. Persist judgments separately from task data and feed prior adjudications explicitly into later report runs with scope/expiry metadata. Add positive and adversarial fixtures.

## AC

- [x] Valid citations resolve to the frozen task text and match the excerpt hash; unknown task IDs, missing locators, and modified excerpts are rejected or downgraded.
- [x] Mechanical status/dependency conflicts and incomplete or uncertain input cannot be presented as unqualified facts.
- [x] Ambiguous theme/relationship, completion scope, ownership, evidence conflict, and insufficient evidence produce stable open judgment records with candidate explanations and opposing evidence.
- [x] Judgment persistence and replay never write or alter Quay task records; subsequent generation consumes only in-scope, non-expired prior decisions.

## DoD

Run the positive and negative validator suite, attach machine-readable results for each trigger, and demonstrate stable judgment IDs across identical inputs. Show a changed source excerpt invalidates the matching citation and a scope-expired decision is excluded on replay. Verify the Quay task store is byte-for-byte unchanged by report validation and judgment persistence. No Cockpit UI is included.

## Evidence

Worktree `task/THSR-003`, cut from develop `302419877b`. Implementation commit `e3bde6647`. Committed evidence: `docs/evidence/THSR-003/{README.md,validation-result.json,judgments.json,adversarial-results.json,replay-result.json,goal-gate.json}` (no worktree-absolute paths).

1. Positive validation: `node scripts/task-history-validation.mjs validate --input docs/evidence/THSR-002/frozen-input.json --report docs/evidence/THSR-002/report.json --store docs/evidence/THSR-003/judgments.json --out docs/evidence/THSR-003/validation-result.json --now 2026-12-14T00:00:00.000Z` → `mechanicalOk=true`, `inputComplete=true`, all six mechanical checks `ok` (schema, taskIdentity, locator, excerptHash, mechanicalAgreement, snapshotCompleteness), **49/49 citations `supported`**, report hash `sha256:b58e9f7f9c00bdffa73170cfb47ebbe30411beb0790411b8e77698107db9af52`.
2. Open judgment records: **4** with stable ids — `judgment-5ad2975c835884a6` and `judgment-8afaedb0a8274991` (`uncertain-input`: needs-human / 429 pending verification), `judgment-8b6b53a258dcd080` (`unorderable-time`: no history timestamp), `judgment-c4bea29253099869` (`completion-scope`: task done while the broader domain is unfinished). Each carries ≥2 candidate interpretations with positive and negative evidence, impacted claims/themes, scope and expiry.
3. Positive + adversarial suite: `node scripts/task-history-validation.mjs cases --input docs/evidence/THSR-002/frozen-input.json --report docs/evidence/THSR-002/report.json --cases scripts/__fixtures__/task-history/validation/cases.json --out docs/evidence/THSR-003/adversarial-results.json --now 2026-12-14T00:00:00.000Z` → `allOk=true`, **15/15** (`positive` + 14 adversarial cases), one machine-readable entry per case naming the rule under test: schema, task identity, locator (missing + drift), excerpt hash, mechanical status conflict, dependency conflict, incomplete/truncated input, ambiguous theme, ownership, completion scope, insufficient evidence, evidence conflict, unorderable time.
4. Stable judgment ids across identical inputs: two `validate` runs with the same `--now` produce byte-identical `judgments.json`; `replay --store docs/evidence/THSR-003/judgments.json` → `stableJudgmentIds=true`; the committed store ids equal the fresh validator ids.
5. Changed excerpt invalidates the citation: the focused tests mutate (a) the report's `excerptHash` and (b) the frozen section text itself; in both arms the matching citation is `rejected` (`excerptHashMatches=false` / `excerptRecomputes=false`), and a moved line locator is `downgraded`.
6. Scope-expiry on replay: `node scripts/task-history-goal-gate.mjs --ac AC-502` builds one in-scope, one time-expired and one out-of-scope decision; `evidence.scopeExpiry.excluded` reports `expired` and `out-of-scope`, and neither id appears in `selected`. The focused generation arm asserts `report.priorAdjudications.selected` contains only in-scope, non-expired ids (the expired id is present only under `excluded`) and replay is byte-identical.
7. Read-only Quay store: the focused test and the AC-502 gate hash the real `tasks/` tree before and after validation + judgment persistence → `taskStoreUnchanged=true`; the only writes are the caller-named validation document and judgment store.
8. Focused tests: `node --test scripts/task-history-validation.test.mjs` → **16 pass / 0 fail**; sibling THSR-001/002 `node --test scripts/task-history-snapshot.test.mjs scripts/task-history-report.test.mjs` → 22 pass / 0 fail. Static: `npx tsc --noEmit -p scripts/tsconfig.json` exit 0; `npx oxlint` on the five scripts exit 0.
9. Goal gate: `node scripts/task-history-goal-gate.mjs --ac AC-502 --json --out docs/evidence/THSR-003/goal-gate.json` → `status=supported`, `supported=true`. The no-arg aggregate remains `not-evaluated` because AC-503/THSR-004 is pending — fail-closed, never a false pass.
10. Scope boundary: no Cockpit UI, no task/session association, no Quay task-state writer; semantic consumption is limited to the optional `generate --judgments` prior-decision channel, and THSR-002's committed report/evidence stay byte-identical.

该轴仍暗,理由:本任务只新增校验/判断记录 CLI 与只读的报告消费通道，不改 provider 运行时调用面或 goal 判据，因此不产生可量化的 L_D/L_G 深轴读数。

## Touches

- tasks/THSR-003.md
- scripts/task-history-validation.mjs (new)
- scripts/task-history-judgments.mjs (new)
- scripts/task-history-validation.test.mjs (new)
- scripts/__fixtures__/task-history/validation/ (new)
- docs/evidence/THSR-003/ (new)
- scripts/task-history-report.mjs
- scripts/task-history-report.schema.json
- scripts/task-history-goal-gate.mjs