---
id: AC-512
title: Provider descriptor 与执行组合只有一个能力来源
status: achieved
kind: criterion
goal: GOAL-063
criterion: npx tsx --test
  server/modules/providers/tests/provider-descriptor-consistency.test.ts
expect: The focused contract test passes and proves runtime/host capability is
  resolved from one typed provider descriptor, registered providers cannot
  disagree with a parallel capability matrix, and host driver dependencies are
  supplied at the composition root rather than captured as hidden process-wide
  state.
origin: "GOAL-063 architecture plan task 4: consolidate provider capability
  composition and explicit host-driver dependencies."
activatedAt: 2026-12-15T03:17:21.463Z
statusLog:
  - at: 2026-12-15T03:17:21.463Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T04:31:17.575Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-15T03:17:21.463Z
---
