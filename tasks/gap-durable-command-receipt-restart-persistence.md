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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts` exits 0 against a temporary real SQLite database and proves accepted/terminal rows survive restart, post-dispatch non-terminal rows become unknown, and unknown is never automatically dispatched again.
- [ ] `node scripts/check-command-receipt-schema.mjs --check` exits 0 and proves command identity uniqueness, terminal transition idempotency, bounded retention fields, no prompt/transcript payload columns, and a migration/readback path from a fresh database.

## DoD

A real database-backed receipt repository is wired into the shipped database initialization and can be read back after a process restart; the old boot adjudicator records an explicit reason and preserves evidence references, while unknown commands remain manual-review data rather than an implicit retry queue.

## Touches

- server/modules/database/schema.ts
- server/modules/database/repositories/observation/durable-command-receipt.db.ts (new)
- server/modules/database/repositories/observation/index.ts
- server/modules/command-receipts/durable-command-receipt.ts
- server/modules/command-receipts/durable-command-receipt-repository.ts (new)
- server/modules/command-receipts/tests/durable-command-receipt-restart.test.ts (new)
- scripts/check-command-receipt-schema.mjs (new)
- tasks/gap-durable-command-receipt-restart-persistence.md