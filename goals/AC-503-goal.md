---
id: AC-503
status: achieved
kind: criterion
goal: GOAL-061
criterion: node scripts/task-history-goal-gate.mjs --ac AC-503
expect: The executable Cockpit acceptance gate runs real-page interaction and
  UI-scenario checks for report loading, evidence navigation, human judgments,
  and stale/failed fallback. It fails closed while its test artifact is absent
  or any check fails.
origin: GOAL-061 AC-503 executable acceptance gate; planned carrier
  implementation is THSR-004.
activatedAt: 2026-12-14T06:54:50.420Z
statusLog:
  - at: 2026-12-14T06:54:50.420Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T08:55:05.018Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T06:54:50.420Z
---
