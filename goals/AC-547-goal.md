---
id: AC-547
status: draft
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
---
