---
id: gap-durable-command-receipt-control-wiring
title: 把 durable receipt 接入 control.send、run_get 与 peer delivery
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-durable-command-receipt-contract
  - gap-durable-command-receipt-restart-persistence
goal_ac: AC-549
---
## Proposal

把 durable receipt 接入现有统一 control.send，而不是让 WebSocket、MCP、scheduled 或 provider 各自写账。accepted 在 WebSocket chat.send 和 MCP session_send 返回前共享同一写入；run_get 在 live registry miss 时读取 durable receipt；terminal transition 与旧 boot adjudication使用同一 repository；context-events knowledge delivery reader 通过 adapter 读取同一 accepted correlation，保持已有错目标/旧回复/无 transcript 的 unknown 负控。新读面若需要 MCP 暴露，必须经过现有 shared-instance operation catalog/default-deny。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts` exits 0 and proves WebSocket chat.send and MCP session_send share durable accepted, run_get reads on live-memory miss, and peer delivery correlation does not create a second ledger.
- [ ] `node scripts/verify-command-receipt-auth-wiring.mjs --check` exits 0 and proves every new REST/WS/MCP read entry is classified, Reader/Writer behavior is explicit, and an unclassified entry is refused before handler side effects.

## DoD

A real isolated gateway composition exercises both send transports, a durable receipt readback, a peer_result fact readback, and the shared-instance gate; existing run_get and knowledge_facts contracts remain compatible and no transcript正文 is stored.

## Touches

- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/websocket/services/dispatch/chat-websocket.service.ts
- server/modules/mcp-gateway/tools/sessions/mcp-session-send.ts
- server/modules/mcp-gateway/tools/read/mcp-run-get.ts
- server/modules/context-events/knowledge-peer-delivery-read.ts
- server/modules/context-events/knowledge-peer-delivery.ts
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/command-receipts/durable-command-receipt-repository.ts
- server/modules/command-receipts/durable-command-receipt-control.ts (new)
- server/modules/command-receipts/index.ts
- server/mcp-control-deps.ts
- server/cockpit-liaison-wiring.ts
- server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts (new)
- scripts/verify-command-receipt-auth-wiring.mjs (new)
- scripts/suite-duration-baseline.tsv
- tasks/gap-durable-command-receipt-control-wiring.md
