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

- [ ] Valid citations resolve to the frozen task text and match the excerpt hash; unknown task IDs, missing locators, and modified excerpts are rejected or downgraded.
- [ ] Mechanical status/dependency conflicts and incomplete or uncertain input cannot be presented as unqualified facts.
- [ ] Ambiguous theme/relationship, completion scope, ownership, evidence conflict, and insufficient evidence produce stable open judgment records with candidate explanations and opposing evidence.
- [ ] Judgment persistence and replay never write or alter Quay task records; subsequent generation consumes only in-scope, non-expired prior decisions.

## DoD

Run the positive and negative validator suite, attach machine-readable results for each trigger, and demonstrate stable judgment IDs across identical inputs. Show a changed source excerpt invalidates the matching citation and a scope-expired decision is excluded on replay. Verify the Quay task store is byte-for-byte unchanged by report validation and judgment persistence. No Cockpit UI is included.

## Touches

- tasks/THSR-003.md
