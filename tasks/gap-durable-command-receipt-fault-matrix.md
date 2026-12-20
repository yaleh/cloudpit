---
id: gap-durable-command-receipt-fault-matrix
title: 落地 durable command receipt crash/restart fault matrix
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-durable-command-receipt-restart-persistence
  - gap-durable-command-receipt-control-wiring
goal_ac: AC-550
---
## Proposal

建立独立故障矩阵验收，不把正常路径 green 当作跨重启可靠性。使用真实临时 SQLite、真实 control.send 组合和受控 provider seam，在 R0 insert-before、R1 accepted commit、R2 dispatch-marker、R3 provider-call、R4 terminal-commit、R5 client-ACK 边界注入退出或延迟，重启后读取 receipt、provider dispatch count 和 adjudication。矩阵必须把 command receipt 事实与 transcript source availability 分开，不能用 transcript 丢失伪造命令失败或成功。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts` exits 0 and records all six boundaries with expected state, provider dispatch count, restart reading, and adjudication.
- [x] `node scripts/verify-command-receipt-fault-evidence.mjs --check` exits 0 and proves R0 has no accepted/effect, R1 has accepted without proven dispatch, R2/R3 become unknown, R4 remains terminal, R5 remains queryable, and no unknown is auto-replayed.

## DoD

The repository contains a reproducible crash/restart harness and a committed evidence report generated from the real command path; every matrix row names the evidence used and the absence of evidence, not a guessed provider outcome.

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts` exit 0, 1/1 pass. Each of the six boundaries runs the shipped `createDurableCommandReceiptRepository` + `createCommandReceiptSink` over a real temporary SQLite file created by `initializeDatabase()`, crashes by `closeConnection()`, restarts with `initializeDatabase()` over the same file, then reads the next-boot adjudication through `createCommandReceiptReadPort` / `readDurableReceiptForMiss`, with a counted provider seam. Readings: R0 insert-before `receiptState=null` `providerDispatchCount=0` `adjudication={unknown:[],kept:[]}` (no accepted row, no effect); R1 accepted-commit `state=accepted` `dispatch=0` `kept=[fault-R1]` `durableReadByDeliveryId=false` (accepted without a proven dispatch); R2 dispatch-marker `before=dispatching` → `unknown` `dispatch=0` `unknown=[fault-R2]`; R3 provider-call `before=dispatching` → `unknown` `dispatch=1`; R4 terminal-commit `succeeded` terminal `dispatch=1`, adjudication leaves it; R5 client-ack `succeeded` terminal `dispatch=1` `durableReadByDeliveryId=true` (queryable through the shipped read surface). Every boundary is run with the transcript source present and absent and yields identical receipt readings (`transcriptIndependent=true`); no `unknown` auto-replays (`providerDispatchCountAfterReplay == providerDispatchCount`; `requestAutoReplay` → `unknown-not-replayable`; a `dispatching` write → `illegal-transition`).
- AC2: `node scripts/verify-command-receipt-fault-evidence.mjs --check` exit 0, 10/10 readings. It re-runs the harness through the project `tsx`, independently proves each of the six boundary claims plus "no unknown auto-replayed" and "receipt fact independent of transcript availability", and confirms `docs/evidence/durable-command-receipt-fault-matrix.json` is byte-reproducible from the fresh run.
- Static: `npx tsc --noEmit -p server/tsconfig.json` exit 0; `npx tsc --noEmit -p scripts/tsconfig.json` exit 0; `npx oxlint <changed files>` exit 0.
- Architecture: `architecture-ratchet.test.ts` 10/10 pass (the change adds no scanned source file; `tests/` is pruned from the scan). `server-import-cycle-budget.test.ts` 16/16 pass with `files=1048 staticEdges=4271 sccs=[]` — the harness and checker add no server source import edge.

## ADR-007 暗轴

- L_G import-cycle-budget: sccs=0

The change adds only a test file, a verification script and a committed evidence report; it introduces no server source import edge, so the import graph gains no non-trivial SCC and the dark axis stays at zero.

## Touches

- server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts (new)
- server/modules/command-receipts/durable-command-receipt-repository.ts
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/mcp-gateway/tools/read/mcp-run-get.ts
- server/modules/providers/tests/claude-resident-ledger-transitions.test.ts
- scripts/verify-command-receipt-fault-evidence.mjs (new)
- docs/evidence/durable-command-receipt-fault-matrix.json (new)
- tasks/gap-durable-command-receipt-fault-matrix.md