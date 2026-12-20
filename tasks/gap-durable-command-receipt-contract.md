---
id: gap-durable-command-receipt-contract
title: 冻结 durable command receipt 身份与未知结果 contract
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-547
---
## Proposal

GOAL-045 已完成进程内 delivery/turn 语义；本任务只冻结其跨重启后继 contract，不重写 resident ledger。定义 clientCorrelationId、commandId、deliveryId、runId、providerMessageId 的不同职责，定义 accepted/dispatching/queued/running/succeeded/failed/cancelled/unknown 的事实语义，并明确 unknown 不是 failed、不能自动 replay。契约必须适配已完成的 context-events knowledge delivery correlation，而不是再造第二套 delivery identity。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-contract.test.ts` exits 0 and proves the five identifiers are distinct, legal transitions are explicit, duplicate terminal transitions are idempotent, and unknown is not failed or auto-replayable.
- [x] `node scripts/verify-durable-command-receipt-contract.mjs --negative-controls` exits 0 and demonstrates that collapsing client correlation into execution id, inventing provider queue evidence, and replaying unknown each fail closed.

## DoD

The repository contains one production contract/state-machine surface consumed by the later persistence and wiring tasks, with real tests exercising both positive transitions and negative controls; no second session delivery ledger or transcript copy is introduced.

## ADR-007

- L_G import-cycle-budget: cycles=0

## Touches

- server/modules/context-events/knowledge-delivery-ledger.ts
- server/modules/context-events/index.ts
- server/modules/command-receipts/durable-command-receipt.ts (new)
- server/modules/command-receipts/index.ts (new)
- server/modules/command-receipts/tests/durable-command-receipt-contract.test.ts (new)
- scripts/verify-durable-command-receipt-contract.mjs (new)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-durable-command-receipt-contract.md

## Blocker

resolved 2026-12-21 — the prior exited-not-landed round's only red was the AC-455 recorded-change directory ratchet rejecting the new `modules/command-receipts` module directory. Added `modules/command-receipts` to both `GATE_DIRECTORY_PIN` in `server/shared/tests/cloudpit-goal-exit-gate.test.ts` and `moduleDirectories` in `server/shared/tests/cloudpit-goal-exit-gate.baseline.json` in the same reviewed change (the package is a leaf: its files import only each other, no cross-directory edge, so sccs=[] and cycleGroups are untouched, utilsLineCount unchanged at 116). Both ratchet files are now declared in `## Touches`. `server/shared/tests/cloudpit-goal-exit-gate.test.ts` now passes (extra=[] pin=143 duplicatePinEntries=0).