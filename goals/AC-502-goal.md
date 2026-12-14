---
id: AC-502
status: achieved
kind: criterion
goal: GOAL-061
criterion: node scripts/task-history-goal-gate.mjs --ac AC-502
expect: The executable claim-validation acceptance gate runs positive and
  adversarial tests for schema, task/evidence locators, excerpt hashes,
  mechanical conflicts, incomplete inputs, stable judgment IDs, and read-only
  persistence. It fails closed while its test artifact is absent or any check
  fails.
origin: GOAL-061 AC-502 executable acceptance gate; planned carrier
  implementation is THSR-003.
activatedAt: 2026-12-14T06:54:45.146Z
statusLog:
  - at: 2026-12-14T06:54:45.146Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T08:07:54.698Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:45.146Z
---
