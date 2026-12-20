---
id: AC-554
status: achieved
kind: criterion
goal: GOAL-073
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/observation/tests/engineering-case-contract.test.ts
expect: The case contract test exits 0 and proves stable case identity,
  verified/candidate/superseded/stale/unknown states, source revision and
  fingerprint provenance, evidence requirements, and that case storage does not
  mirror complete provider transcript content.
origin: GOAL-073 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:10:55.680Z
statusLog:
  - at: 2026-12-20T16:10:55.680Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T17:52:33.974Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:10:55.679Z
---
