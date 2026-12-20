---
id: AC-548
status: achieved
kind: criterion
goal: GOAL-071
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts
expect: "The restart test exits 0 against a real temporary SQLite database and
  production composition seam: receipt exists before accepted is returned,
  terminal receipts survive restart, non-terminal post-dispatch receipts become
  explicit unknown, and no unknown command is automatically dispatched a second
  time."
origin: GOAL-071 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:03:33.872Z
statusLog:
  - at: 2026-12-20T16:03:33.872Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T17:39:23.746Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:03:33.872Z
---
