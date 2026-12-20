---
id: AC-556
status: achieved
kind: criterion
goal: GOAL-073
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/engineering-case-query.test.ts
expect: The query test exits 0 and proves read-only exact/prefix/substring and
  structured filters over verified solutions, failed experiments, and
  engineering decisions; every result returns source refs and evidence refs;
  source errors cannot yield a verified result; the fixed retrieval fixture
  reports recall, source correctness, stale-result rate, and incremental cost.
origin: GOAL-073 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:12:52.400Z
statusLog:
  - at: 2026-12-20T16:12:52.400Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T18:46:50.080Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:12:52.399Z
---
