---
id: AC-547
status: achieved
kind: criterion
goal: GOAL-071
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/command-receipts/tests/durable-command-receipt-contract.test.ts
expect: The contract test exits 0 and proves client correlation, command,
  delivery, run, and provider identifiers are distinct;
  accepted/dispatching/queued/running/terminal/unknown transitions are explicit;
  duplicate terminal transitions are idempotent; unknown is not failed and is
  not auto-replayable.
origin: GOAL-071 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:01:44.831Z
statusLog:
  - at: 2026-12-20T16:01:44.831Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T17:17:07.672Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:01:44.831Z
---
