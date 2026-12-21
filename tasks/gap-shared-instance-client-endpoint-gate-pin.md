---
id: gap-shared-instance-client-endpoint-gate-pin
title: "Shared-instance: pin AC-557 census gate invariants (empty
  APP_UI/SETTINGS backlogs, deny-only backlog)"
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - multi-user
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-557
---
## Proposal

AC-557（GOAL-070 退出条件 1 的客户端端点积压闸）在 2026-12-21 实测 4/4 pass：`client endpoints=222 backlog=24 unresolved=8`，`APP_UI_BACKLOG` 与 `SETTINGS_BACKLOG` 为空，剩余 24 条全部属于显式 `deny` 组。提供该 census 与清空两组积压的任务（`gap-shared-instance-client-endpoint-inventory-parity`、`gap-shared-instance-app-ui-rest-parity`、`gap-shared-instance-settings-rest-parity`）均已 `done`，且没有任务声明 `goal_ac: AC-557`。

判据本体 `server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` 目前只断言 `endpoints.length >= 200` 与 `findClientEndpointViolations(...) === []`，把 222/24/8 作为 diagnostic 打印；它没有钉住 AC-557 `expect` 的结构性不变式：`APP_UI_BACKLOG` 与 `SETTINGS_BACKLOG` 必须保持为空、剩余 backlog 条目必须全部是显式 `deny`（或 `hide`）处置。当前 checker 允许把未分类形状以 `gap-*` owner 挂进 `APP_UI_BACKLOG`/`SETTINGS_BACKLOG` 而判据仍绿，于是 AC-557 的 expect 被违反时闸不会红。本任务在不改运行时代码、不改任何路由分类的前提下，把这两条不变式写进判据测试（新增断言：非空 APP_UI/Settings 积压或任意非 deny/hide 处置的 backlog 条目即红），并复跑判据与两条真实红臂 fixture，确认读数维持 222 / 24（全部 deny）/ 8 且负控仍点名违规。

<!-- dedup-ref --> 机制去重（2026-12-21 立案实测）：`grep -rl "^goal_ac: AC-557" tasks/*.md` → 0 命中；相关任务 `gap-shared-instance-client-endpoint-inventory-parity`、`gap-shared-instance-app-ui-rest-parity`、`gap-shared-instance-settings-rest-parity` 均 `done` 且未声明 AC-557。`task-granularity-advice --touches server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts --json` → `peers: []`、`mentions: []`，无 merge candidate，separate。

## AC

- [ ] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` exit 0（4/4 pass、fail 0、diagnostic 仍为 `client endpoints=222 backlog=24 unresolved=8`）；测试正文新增断言使 `APP_UI_BACKLOG.length === 0`、`SETTINGS_BACKLOG.length === 0` 且 `backlogEntries()` 每条 owner ∈ {`deny`, `hide`}，任一不成立即判据红。
- [ ] AC2 两条负控真实红臂保持：`SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=omit-oauth-consent npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` 非零退出且输出含 `unclassified client endpoint GET /api/oauth/authorize/context`；`SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=stale-backlog npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` 非零退出且输出含 `stale backlog entry GET /api/voice/capture`。
- [ ] AC3 改动面仅限判据测试与任务文件：`git diff --name-only <本任务 base>...HEAD` 的每一行都匹配 `^(tasks/gap-shared-instance-client-endpoint-gate-pin\.md|server/modules/auth/tests/shared-instance-client-endpoint-coverage\.test\.ts)$`，无运行时源码或路由分类变更。

## DoD

AC-557 的 census 判据从只打印 222/24/8 读数变成真正钉住 expect 的闸：APP_UI/SETTINGS 积压一非空，或任意 backlog 条目失去显式 deny/hide 处置，判据即红；当前仍 4/4 pass，读数 222 端点 / 24 条全 deny / 8 条列出的 dynamic call sites，两条负控红臂仍点名对应违规。未改运行时源码、未改路由分类、未重启任何服务。

## Touches

- tasks/gap-shared-instance-client-endpoint-gate-pin.md
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts