---
id: gap-command-receipt-retention-observability
title: 调度 command receipt 保留期 sweep 并暴露诊断读数
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`command_receipts` 有 `retain_until` 与 `sweepExpired()`，但生产代码从未调度它（`rg sweepExpired server --glob '!**/tests/**'` 只命中 repository 自身），receipt 会无界增长且没有运营读数。本任务在启动时与固定间隔调度 sweep，保留期放进 server settings 文件（遵循本仓「配置进文件、环境变量克制」的约定），并在诊断读面暴露 receipt 总数、最老一条的 acceptedAt、上次 sweep 的时间与删除数；sweep 或读面失败必须记日志并保持服务可用，不清空未知终态，不引入自动重放。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts` exits 0 and proves boot + interval scheduling keeps the boundary row, removes only strictly-expired receipts with their history, exposes count/oldest/lastSweep readings, and a throwing sweep leaves the service running with a logged failure.
- [ ] `node scripts/verify-command-receipt-retention.mjs --check` exits 0 and proves the retention period is read from the server settings file (file > default; no new ambient env), the diagnostics reading matches a real temporary SQLite state, and no unknown receipt is auto-replayed or silently deleted before its bound.

## DoD

A real temporary database with expired, boundary and live receipts is swept by the production scheduler and read back through the diagnostics surface; the operator can see how many receipts exist, the oldest one, and the last sweep outcome, and a failing sweep is observable without taking the server down.

## Touches

- server/modules/command-receipts/durable-command-receipt-retention.ts (new)
- server/modules/command-receipts/durable-command-receipt-repository.ts
- server/modules/command-receipts/index.ts
- server/modules/settings/server-settings.ts
- server/modules/settings/server-settings-file.ts
- server/modules/settings/settings.routes.ts
- server/mcp-control-deps.ts
- server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts (new)
- scripts/verify-command-receipt-retention.mjs (new)
- tasks/gap-command-receipt-retention-observability.md