---
id: AC-501
status: achieved
kind: criterion
goal: GOAL-061
criterion: node scripts/task-history-goal-gate.mjs --ac AC-501
expect: The executable semantic-generation acceptance gate runs its
  versioned-schema and frozen-experiment tests, verifying themes, developments,
  open items, mechanical comparison, provenance, and the unknown/429 and
  done-versus-domain-completion boundaries. It fails closed while its test
  artifact is absent or any check fails.
origin: GOAL-061 AC-501 executable acceptance gate; planned carrier
  implementation is THSR-002.
activatedAt: 2026-12-14T06:54:36.644Z
statusLog:
  - at: 2026-12-14T06:54:36.644Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T07:51:37.085Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:36.644Z
---
