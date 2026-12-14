---
id: AC-500
status: achieved
kind: criterion
goal: GOAL-061
criterion: node scripts/task-history-goal-gate.mjs --ac AC-500
expect: The executable goal gate runs the frozen task-history snapshot
  acceptance tests, verifying automatic window discovery, explicit dependency
  closure, deterministic content hashes, offline replay, baseline metadata, and
  read-only behavior. It exits nonzero on any failed test.
origin: GOAL-061 AC-500 executable acceptance gate; implemented by
  scripts/task-history-goal-gate.mjs and scripts/task-history-snapshot.test.mjs.
activatedAt: 2026-12-14T06:54:29.678Z
statusLog:
  - at: 2026-12-14T06:54:29.678Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T07:26:51.015Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:29.678Z
---
