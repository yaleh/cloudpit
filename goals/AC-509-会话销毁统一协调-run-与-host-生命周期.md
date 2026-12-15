---
id: AC-509
title: 会话销毁统一协调 Run 与 Host 生命周期
status: achieved
kind: criterion
goal: GOAL-063
criterion: npx tsx --test
  server/modules/providers/tests/session-disposal-coordinator.test.ts
expect: The focused contract test passes and proves single-session and bulk
  archive/delete use one disposal policy for idle, active per-run,
  resident-host, and host-close-failure cases without leaving a live run or host
  unaccounted for.
origin: "GOAL-063 architecture plan task 1: unify session disposal under one
  session execution owner."
activatedAt: 2026-12-15T03:15:07.732Z
statusLog:
  - at: 2026-12-15T03:15:07.732Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T05:34:06.106Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-15T03:15:07.732Z
---
