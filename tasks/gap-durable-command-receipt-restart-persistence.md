---
id: gap-durable-command-receipt-restart-persistence
title: 持久化 command receipt 并实现旧 boot unknown adjudication
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-durable-command-receipt-contract
goal_ac: AC-548
---
## Proposal

在 contract task 落地后，把 command receipt 放进现有 auth.db/database repository 边界，记录 Cloudpit 自己的 accepted/dispatch/terminal 事实和证据引用，不存 prompt、assistant、tool output 或 transcript 正文。accepted 必须在 control.send 返回前写入；terminal transition 幂等；旧 boot 的 post-dispatch 非终态转为 unknown；unknown 不自动重派。使用真实临时 SQLite 和生产组合 seam 验证，而不是只测内存 fake。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts` exits 0 against a temporary real SQLite database and proves accepted/terminal rows survive restart, post-dispatch non-terminal rows become unknown, and unknown is never automatically dispatched again.
- [x] `node scripts/check-command-receipt-schema.mjs --check` exits 0 and proves command identity uniqueness, terminal transition idempotency, bounded retention fields, no prompt/transcript payload columns, and a migration/readback path from a fresh database.

## DoD

A real database-backed receipt repository is wired into the shipped database initialization and can be read back after a process restart; the old boot adjudicator records an explicit reason and preserves evidence references, while unknown commands remain manual-review data rather than an implicit retry queue.

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts` exit 0, 4/4 pass. Each case opens a fresh temp-file SQLite through the shipped `initializeDatabase()`, then restarts via `closeConnection()` + `initializeDatabase()` over the same file. Readings: accepted + terminal identity/history survive; post-dispatch `dispatching`/`queued` rows flip to `unknown` with a persisted `adjudication_reason` naming `boot-1` and a `restart-adjudication:boot-2:command_receipts/...` ref, while a pre-dispatch `accepted` row is kept; `unknown` is terminal, `replayPolicy=forbidden`, `canAutoReplay=false`, a retry `dispatching` transition throws `illegal-transition`, and a second adjudication is a no-op (`unknown=[] kept=[]`, history unchanged); the retention sweep removes only rows strictly past `retain_until`, keeps the exact-boundary row, and cascades the swept receipt's history.
- AC2: `node scripts/check-command-receipt-schema.mjs --check` exit 0, 12/12 readings. It imports the shipped DDL + `COMMAND_RECEIPT_SWEEP_SQL` from `command-receipts.schema.ts` through `tsx` (no copied schema) and drives a real SQLite file: both tables created, every required identity/evidence/retention column present, no prompt/transcript/payload column, every contract state appears in the CHECK vocabulary, `retain_until` NOT NULL + indexed, a duplicate `command_id` refused, a collapsed client-correlation/command id refused, a duplicate terminal transition ignored (`changes=0`, exactly one succeeded row), the sweep removes only strictly-expired receipts and cascades history, and a fresh DB migrates then reads back across close/reopen.
- Static: `npx tsc --noEmit -p server/tsconfig.json` exit 0; `npx tsc --noEmit -p scripts/tsconfig.json` exit 0; `npx oxlint <changed files>` exit 0.
- Architecture: `server-import-cycle-budget.test.ts` reports `files=1038 staticEdges=4225 sccs=[]`, manifest=141 / measured nodes=142, all cases pass; the new `modules/command-receipts -> modules/database` edge is one-way and adds no SCC member. `architecture-ratchet.test.ts` passes 10/0 with `lineBudget total=312782 pinned=312782` (grandfathered files untouched; every new source file is ≤260 lines). `architecture-ratchet-pin-freshness.test.ts` passes 4/0.

## ADR-007 暗轴

- L_G archguard: cycles=0
The directory-level import graph has no non-trivial SCC after the change (`sccs=[]`); the new persistence edge is the sanctioned one-way feature-module -> database direction and is registered in the cycle-budget manifest.

## Touches

- server/modules/database/schema.ts
- server/modules/database/init-db.ts
- server/modules/database/index.ts
- server/modules/database/repositories/observation/command-receipts.schema.ts (new)
- server/modules/database/repositories/observation/durable-command-receipt.db.ts (new)
- server/modules/database/repositories/observation/index.ts (new)
- server/modules/command-receipts/durable-command-receipt.ts
- server/modules/command-receipts/durable-command-receipt-repository.ts (new)
- server/modules/command-receipts/index.ts
- server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts (new)
- scripts/check-command-receipt-schema.mjs (new)
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- tasks/gap-durable-command-receipt-restart-persistence.md