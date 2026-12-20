---
id: AC-549
status: achieved
kind: criterion
goal: GOAL-071
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts
expect: The control wiring test exits 0 and proves WebSocket chat.send and MCP
  session_send share the durable accepted path, run_get reads durable receipt
  state on a live-memory miss, context-events delivery correlation reuses the
  receipt without duplicating a ledger, and authorization remains fail-closed.
origin: GOAL-071 design approved in the 2026-12-20 Cloudpit architecture
  discussion; red-first carrier to be implemented by its task.
activatedAt: 2026-12-20T16:04:15.823Z
statusLog:
  - at: 2026-12-20T16:04:15.823Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-20T18:53:16.453Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-20T16:04:15.823Z
---
