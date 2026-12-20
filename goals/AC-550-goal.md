---
id: AC-550
status: achieved
kind: criterion
goal: GOAL-071
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts
expect: The fault-matrix test exits 0 and records R0 insert-before, R1
  accepted-commit, R2 dispatch-marker, R3 provider-call, R4 terminal-commit, and
  R5 client-ack boundaries with expected receipt state, provider dispatch count,
  restart reading, and adjudication; unknown results are never claimed completed
  or failed without evidence.
origin: GOAL-071 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:05:27.937Z
statusLog:
  - at: 2026-12-20T16:05:27.938Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T19:06:26.178Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:05:27.937Z
---
