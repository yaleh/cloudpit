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

- [ ] A frozen manifest alone is sufficient input; generation does not query live tasks or require a human to select task IDs.
- [ ] Output conforms to a versioned strict JSON schema and records provider/model, prompt/schema versions, and snapshot hash.
- [ ] Reports include themes, developments, open items, and semantic-vs-mechanical comparison while leaving mechanical status/dependency facts untouched.
- [ ] Fixed experiment cases keep the 429 probe unknown/pending verification and distinguish task done from broader domain completion.

## DoD

Run the generator on the frozen materials from THSR-001 and attach the JSON report plus raw model output/config provenance. Demonstrate a complete unattended invocation from manifest to report and a replay with the same manifest; record any model-dependent variation rather than claiming semantic determinism. Run focused schema and fixture tests. No task mutation, evidence adjudication subsystem, or Cockpit UI is included.

## Touches

- tasks/THSR-002.md
