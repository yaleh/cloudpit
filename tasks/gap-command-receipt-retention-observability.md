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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts` exits 0 and proves boot + interval scheduling keeps the boundary row, removes only strictly-expired receipts with their history, exposes count/oldest/lastSweep readings, and a throwing sweep leaves the service running with a logged failure.
- [x] `node scripts/verify-command-receipt-retention.mjs --check` exits 0 and proves the retention period is read from the server settings file (file > default; no new ambient env), the diagnostics reading matches a real temporary SQLite state, and no unknown receipt is auto-replayed or silently deleted before its bound.

## DoD

A real temporary database with expired, boundary and live receipts is swept by the production scheduler and read back through the diagnostics surface; the operator can see how many receipts exist, the oldest one, and the last sweep outcome, and a failing sweep is observable without taking the server down.

## Touches

- server/modules/command-receipts/durable-command-receipt-retention.ts (new)
- server/modules/command-receipts/durable-command-receipt-repository.ts
- server/modules/command-receipts/index.ts
- server/modules/settings/server-settings.ts
- server/modules/settings/server-settings-file.ts
- server/modules/settings/command-receipts.settings.ts (new)
- server/modules/settings/settings.routes.ts
- server/modules/settings/tests/shared-instance-settings-route-coverage.test.ts
- server/modules/auth/shared-instance/rest-inventory-settings.ts
- server/modules/database/repositories/observation/durable-command-receipt.db.ts
- server/mcp-control-deps.ts
- server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts (new)
- scripts/verify-command-receipt-retention.mjs (new)
- tasks/gap-command-receipt-retention-observability.md

## 验证记录

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/command-receipts/tests/durable-command-receipt-retention.test.ts` → 3/3 pass（boot+interval 保留边界行、只删严格过期并级联 history、count/oldest/lastSweep 读数、抛错 sweep 记日志且调度存活）。
- AC2：`node scripts/verify-command-receipt-retention.mjs --check` → 11/11 readings PASS（settings 文件 > 默认、无 per-key env、诊断与真实临时 SQLite 一致、unknown 不自动重放且未过界不删除）。
- 附带：`tsc -p server/tsconfig.json`、`tsc -p scripts/tsconfig.json`、architecture-ratchet、server-import-cycle-budget、settings/command-receipts/shared-instance 测试均通过。
- 新增 `GET /api/settings/command-receipts` 诊断读面需要 REST inventory 行与 settings 路由策略测试分支，故相应补充 `rest-inventory-settings.ts` 与 `shared-instance-settings-route-coverage.test.ts`。
- retention 设置块由 `settings/command-receipts.settings.ts` 的聚焦读取器读同一 SERVER settings 文件（复用 `resolveServerSettingsFileTarget` 与同一 block parser），`mcp-control-deps.ts` 用该值建立 repository 并调度 sweep。

该轴仍暗,理由:本任务在既有目录内新增 retention 模块与 settings→command-receipts 单向边，未新增目录或文件环；server-import-cycle-budget 的 sccs 与 nodeCount 不变、architecture-ratchet 全绿，无新的 L_D/L_G 结构读数。

## Blocker

**2026-12-21T04:11:24.069Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: exit null
- run_id：wk-prod-anchor
- session_id：09385f33-d0af-484d-b81c-b4e02c12a6b6
