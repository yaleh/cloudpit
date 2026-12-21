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

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` exit 0（4/4 pass、fail 0、diagnostic 仍为 `client endpoints=222 backlog=24 unresolved=8`）；测试正文新增断言使 `APP_UI_BACKLOG.length === 0`、`SETTINGS_BACKLOG.length === 0` 且 `backlogEntries()` 每条 owner ∈ {`deny`, `hide`}，任一不成立即判据红。
- [x] AC2 两条负控真实红臂保持：`SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=omit-oauth-consent npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` 非零退出且输出含 `unclassified client endpoint GET /api/oauth/authorize/context`；`SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=stale-backlog npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` 非零退出且输出含 `stale backlog entry GET /api/voice/capture`。
- [x] AC3 改动面仅限判据测试与任务文件：`git diff --name-only <本任务 base>...HEAD` 的每一行都匹配 `^(tasks/gap-shared-instance-client-endpoint-gate-pin\.md|server/modules/auth/tests/shared-instance-client-endpoint-coverage\.test\.ts)$`，无运行时源码或路由分类变更。

## DoD

AC-557 的 census 判据从只打印 222/24/8 读数变成真正钉住 expect 的闸：APP_UI/SETTINGS 积压一非空，或任意 backlog 条目失去显式 deny/hide 处置，判据即红；当前仍 4/4 pass，读数 222 端点 / 24 条全 deny / 8 条列出的 dynamic call sites，两条负控红臂仍点名对应违规。未改运行时源码、未改路由分类、未重启任何服务。

## Evidence

实现（worktree `task/gap-shared-instance-client-endpoint-gate-pin`，commit `b5d584d33`，仅改判据测试 1 文件 +26/−1；随后 merge `develop` 至 `4868a6ceb`，merge 后复跑仍绿）：

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts` → exit 0，`tests 4 / pass 4 / fail 0`，diagnostic `client endpoints=222 backlog=24 unresolved=8`（改动前后与 merge develop 后三次读数一致）。新增断言在 AC1 测试体内、先于端点扫描：`APP_UI_BACKLOG.length === 0`、`SETTINGS_BACKLOG.length === 0`、`findBacklogDispositionViolations()`（每条 backlog owner 必须为 `deny`/`hide`）deepEqual `[]`。
- 非空转正控：临时把 `APP_UI_BACKLOG` 改为 `['GET /api/projects']` → 判据 exit 1，`AssertionError [ERR_ASSERTION]: the app-UI parity bucket must stay empty — classify the shape or move it to the deny backlog`（日志行 27）；随后以 `/tmp` 备份按字节复原，复原后 sha256 `f4ce6ba768ad624897f919badf8c864c4629f20e6142101971ed34c37ac2c714` 与改动前备份一致，`git status` 只剩本任务测试文件的已提交 diff。
- AC2：`SHARED_INSTANCE_CLIENT_COVERAGE_FIXTURE=omit-oauth-consent` → exit 1，输出含 `unclassified client endpoint GET /api/oauth/authorize/context at src/shared/api/clientCore.ts:63 …`；`=stale-backlog` → exit 1，输出含 `stale backlog entry GET /api/voice/capture — already classified (metadata.read); remove it from the backlog`。
- AC3：pre-merge `git diff --name-only 6833c3882...HEAD` → 仅 `server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts`；`anti-drift-touches-check --task … --worktree <WT> --merge-target develop` → `ANTI-DRIFT OK … 1 actual file(s), all within declared Touches`，exit 0。运行时源码、路由分类、`src/shared/api/*` 与任何服务均未改动/重启。
- 附：`registry-bare-filename-scan --check --root <WT>` exit 1 是已知非 quay-shaped 根自检红（known-sample `supervisor-bus-identity.sh` 的 carrier `plugin/scripts/quay-deliver.ts` 在本仓不存在；pristine develop 检出同一读数），实质读数 `--scan`：`0 script(s) referenced by bare filename in 206 carrier(s)`，非本任务裸文件名 pin。

## ADR-007

该轴仍暗,理由: 本任务只新增判据测试断言与纯测试内不变式函数，不新增/搬移任何 src 或 server 运行时 import 边，L_D/L_G 无可归因读数。

## Touches

- tasks/gap-shared-instance-client-endpoint-gate-pin.md
- server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts