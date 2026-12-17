---
id: AC-511
title: Provider launch metadata 与 transcript search 通过能力分派
status: achieved
kind: criterion
goal: GOAL-063
criterion: npx tsx --test
  server/modules/providers/tests/provider-launch-search-owner.test.ts
expect: The focused contract test passes and proves provider-owned launch
  metadata and transcript search parsing are selected through declared
  capabilities, with Agy profile binding preserved, unsupported providers
  handled explicitly, and no provider-name dispatch added to shared callers.
origin: "GOAL-063 architecture plan task 3: move Agy launch/profile metadata and
  provider-specific conversation search parsing behind provider capabilities."
activatedAt: 2026-12-15T03:16:39.432Z
statusLog:
  - at: 2026-12-15T03:16:39.432Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T05:02:55.996Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-15T03:16:39.432Z
---
