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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts` exits 0 and records all six boundaries with expected state, provider dispatch count, restart reading, and adjudication.
- [ ] `node scripts/verify-command-receipt-fault-evidence.mjs --check` exits 0 and proves R0 has no accepted/effect, R1 has accepted without proven dispatch, R2/R3 become unknown, R4 remains terminal, R5 remains queryable, and no unknown is auto-replayed.

## DoD

The repository contains a reproducible crash/restart harness and a committed evidence report generated from the real command path; every matrix row names the evidence used and the absence of evidence, not a guessed provider outcome.

## Touches

- server/modules/command-receipts/tests/durable-command-receipt-fault-matrix.test.ts (new)
- server/modules/command-receipts/durable-command-receipt-repository.ts
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/mcp-gateway/tools/read/mcp-run-get.ts
- server/modules/providers/tests/claude-resident-ledger-transitions.test.ts
- scripts/verify-command-receipt-fault-evidence.mjs (new)
- docs/evidence/durable-command-receipt-fault-matrix.json (new)
- tasks/gap-durable-command-receipt-fault-matrix.md