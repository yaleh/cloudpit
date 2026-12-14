---
id: AC-500
status: active
kind: criterion
goal: GOAL-061
criterion: node scripts/task-history-goal-gate.mjs
expect: The executable goal gate verifies the task-history report end-to-end
  criteria against generated report runs and test evidence; exits 0 only when
  every active AC is supported, otherwise emits a specific failing or
  not-evaluated reason.
origin: GOAL-061 AC-500 criterion is wired to the project gate command;
  implementation is tracked by THSR-001 and its downstream stages.
activatedAt: 2026-12-14T06:54:29.678Z
statusLog:
  - at: 2026-12-14T06:54:29.678Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:29.678Z
---
