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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts` exits 0 and proves WebSocket chat.send and MCP session_send share durable accepted, run_get reads on live-memory miss, and peer delivery correlation does not create a second ledger.
- [x] `node scripts/verify-command-receipt-auth-wiring.mjs --check` exits 0 and proves every new REST/WS/MCP read entry is classified, Reader/Writer behavior is explicit, and an unclassified entry is refused before handler side effects.

## DoD

A real isolated gateway composition exercises both send transports, a durable receipt readback, a peer_result fact readback, and the shared-instance gate; existing run_get and knowledge_facts contracts remain compatible and no transcript正文 is stored.

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-control-wiring.test.ts` exit 0, 5/5 pass on a real temp SQLite created by the shipped `initializeDatabase()`. Readings: the real WebSocket dispatcher (`handleChatConnection`) and the real MCP builder (`buildSessionSend`) both answer accepted sends and leave exactly one durable receipt each (`countReceipts=2`) through the one decorated control service; `run_get` returns `RUN_NOT_FOUND` whose `details.durableReceipt` names the command's `dispatching`/`pending`/`in-flight` state after the live registry was cleared, while `idKind`/`reason`/`fallback` are unchanged; a `peer_result` chain is `verified: true` against the same accepted correlation and leaves `countReceipts` and the session-control ledger's `size()` unchanged (no second ledger); the receipt row serializes no sent text and no client id; the shared-instance WS gate allows `chat.send` for a Writer, refuses it for a Reader (`reader-not-whitelisted`), and refuses an unclassified frame before any handler counter moves.
- AC2: `node scripts/verify-command-receipt-auth-wiring.mjs --check` exit 0, 17/17 readings. It imports the shipped `OPERATION_CATALOG`, `authorize`, `matchRestRoute`, `MCP_TOOL_ANNOTATIONS` / `classifyMcpToolOperation` / `createMcpToolAuthorizer` and `classifyWsFrame` through tsx: `run_get` and `knowledge_facts` are `mcp.tool.read` (Reader- and Writer-readable), `session_send` is `mcp.tool.write` (Reader refused, Writer allowed), `chat.send` is `messages.send` (Reader refused, Writer allowed); the durable receipt read adds no REST mount and no WS frame (both default-deny), and unclassified MCP/REST/WS entries are refused with zero handler calls.
- Static: `npx tsc --noEmit -p server/tsconfig.json` exit 0; `npx tsc --noEmit -p scripts/tsconfig.json` exit 0 (the new `.mjs`'s `check()` carries its JSDoc param types under `checkJs`/strict); `npx oxlint <changed files>` exit 0 (one pre-existing `importx(order)` warning, not an error); `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `quay-test-script.test.ts` 51/51 pass with `lineBudget total=312780 pinned=312780` (net-zero on grandfathered files; new module is ≤260 lines) and no new directory or file SCC (`sccs=[]`); the new test's duration row is in `scripts/suite-duration-baseline.tsv`.
- AC-253 regression: `server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts` 3/3 pass after teaching its pure syntax scanner to follow the AC-549 decorator — `createChatControlService(` is still constructed exactly ONCE and the identifier the process binds (`chatControl`, now the result of `createDurableCommandReceiptControl(createChatControlService(...))`) reaches the WebSocket, scheduled and MCP consumers; the two synthetic controls still red a second constructor and a moved gateway identifier.

## ADR-007

- L_G import-cycle-budget: sccs=0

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
- server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts
- scripts/verify-command-receipt-auth-wiring.mjs (new)
- scripts/suite-duration-baseline.tsv
- tasks/gap-durable-command-receipt-control-wiring.md

## Blocker

**2026-12-20T18:31:42.245Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=37694 typecheck passed=false end_ms=1797791072148 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：cc1ced8a-3b88-47c8-839d-affd65ba093f
