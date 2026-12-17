---
id: AC-510
title: Provider session artifact 与同步差异由策略承载
status: achieved
kind: criterion
goal: GOAL-063
criterion: npx tsx --test
  server/modules/providers/tests/provider-session-artifact-owner.test.ts
expect: The focused contract test passes and proves transcript roots, owner
  scope, artifact matching, and per-artifact indexing are provided through
  registered provider strategies while shared synchronization orchestrates only
  provider-neutral work and DSH authorization boundaries remain enforced.
origin: "GOAL-063 architecture plan task 2: move DSH indexing and watcher
  artifact matching behind provider-owned contracts."
activatedAt: 2026-12-15T03:15:56.313Z
statusLog:
  - at: 2026-12-15T03:15:56.313Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T05:21:58.809Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-15T03:15:56.313Z
---
