---
id: gap-shared-instance-route-definition-registry
title: 共享实例路由定义对象与注册表（阶段 0–1）：真实路由覆盖检查器 + provider/reply-suggestions tracer bullet
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - security
  - auth
  - multi-user
  - architecture
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-539
---
<!-- dedup-ref --> 相关但不重复：`gap-discussions-rest-inventory-missing`（done）只补 mount 级行；`MU-04`（done）建立 mount 级 gate；`gap-shared-instance-audit-f1-stale-after-remediation`（done）修的是审计工具状态机；`PW-05`（todo）共享 `docs/security/shared-instance-entry-audit.md`、`docs/security/shared-instance-entry-inventory.json` 与 `scripts/shared-instance/entry-audit.mjs` 的文档/计数 pin，但它的机制是改密验收。本条是 route-level 定义对象、注册表与真实 router stack 覆盖；保持 separate：独立验收面，共享文件只做 pin 协同。

## Proposal

当前生产（`SHARED_INSTANCE=1`，2026-12-19 构建 `41919f77`）在编辑框切换模型时返回 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED: Forbidden`；同一时刻 chips（`POST /api/reply-suggestions`）与 Polish（`POST /api/reply-suggestions/draft-rewrite`）也不可用。根因不是 CSRF（CSRF 修复 `e5e07f33a` 已在构建里），而是 MU-04 的 REST 清单与真实 Express 路由是两份手写路径表，已经漂移：

- 清单写 `POST /sessions/:sessionId/active-model`，真实路由是 `POST /:provider/sessions/:sessionId/active-model`（`provider.routes.ts:739`）；GET 版本从未登记。
- 用真实 `router.stack` 对比 `/api/providers`，发现 22 条真实路由未分类：active-model GET/POST、active-effort、lifecycle-mode、permission-mode-repair、service-profile、approvals 列表/decision、auth/status、models CRUD/duplicate、skills、mcp servers、commands、search/sessions。
- `/api/reply-suggestions` 5 条真实路由全部未分类。
- `rest-inventory.ts` 对未匹配请求走 `* * write null`，`rest-gate.ts:56` 在认证/CSRF 之前对所有角色返回 403；审计文档却写着 writer 可用。
- 现有测试看不到：`shared-instance-rest.test.ts:188` 对 `operation === null` 直接 `continue`；`shared-instance-writer.test.ts` 的 Writer 正控只挂 4 条合成路由；multi-browser e2e 的 REST 列表也没有真实 provider/reply-suggestions 路由。

本任务交付阶段 0–1：抽 `Principal` / `Operation` / `RouteDefinition` / `RouteRegistry` / `AuthorizationPolicy` / `CsrfGuard` / `AuditSink` 等对象与端口；让路由声明本身携带 operation；`RouteRegistry` 由真实 Router stack 生成/校验；新增结构化覆盖测试（先红后绿、含负控）；以 `/api/providers`（22 条）与 `/api/reply-suggestions`（5 条）为 tracer bullet 完成分类并删除死行。其余 mount 进入冻结的 `PENDING_ROUTE_DEFINITIONS` 清单（每条带原因与阶段 2 跟进），检查器对清单外新增未分类路由立即红；清空清单属于阶段 2 的 P0 功能任务，本任务不伪装成已完成。保留默认拒绝、Reader 白名单、CSRF、单用户模式行为不变；不在这里删除模式开关（阶段 3）。

## Plan

1. **阶段 0 — 领域对象与端口（无行为变化）**：把 `Principal`（userId/role/authMethod/tokenId）、`Operation`（name/capability/surface/operationClass）、`RouteDefinition`（method/path/operation/guard）、`RouteRegistry`、`AuthorizationPolicy`、`CsrfGuard`、`AuditSink`、`AccountLookup` 抽成明确的值对象/领域服务/端口；`rest-gate` 退化为组合这些协作者的 Facade，`entry-gate` 改为注入 `AccountLookup` 而不是直接 import `userDb`，`ws-gate`/`mcp-gate` 只做 transport 适配。现有 shared-instance 测试必须先全绿，证明行为未变。
2. **阶段 1a — 路由定义原语**：新增 `protectedRoute(router, method, path, operation, handler)` 与 `publicRoute(...)`；`RouteDefinition` 和 operation 同源；各模块导出自己的 `RouteDefinition[]`，composition root 组装 `RouteRegistry` 并注入 gate。operation 目录补齐 `providers.manage`、`replySuggestions.*` 等 REST 操作；capability/surface 必须与 contract 一致。
3. **阶段 1b — 真实 router stack 覆盖检查器**：新增 `shared-instance-route-coverage.test.ts`，递归遍历真实 Express `router.stack`（含 `/:provider/approvals` 与 `/:provider/sessions/:sessionId/service-profile` 这类子路由），把完整 method+path 交给 `RouteRegistry.resolve`；断言每条实际路由都解析到非 null operation 或显式 public。负控：fixture 中加一条未定义路由，检查器必须红。未迁移 mount 只能出现在 `PENDING_ROUTE_DEFINITIONS`（逐条写原因与阶段 2 跟进）；清单外新增未分类路由立即红。
4. **阶段 1c — provider tracer bullet**：迁移全部 22 条真实路由并删除三条死行（`rest-inventory.ts:174/175/177` 的无 `:provider` 形状）。operation 映射：GET `/:provider/sessions/:id/active-model` → `sessions.detail`；POST active-model / active-effort / lifecycle-mode / permission-mode-repair / service-profile → `sessions.update`；GET `/:provider/approvals` → `sessions.detail`；POST `/:provider/approvals/:requestId/decision` → `approvals.decide.rest`（契约已有）；GET auth/status、commands、models、skills、mcp servers → `metadata.read`；models/skills/mcp 的写 → `providers.manage`；GET `/search/sessions` → `sessions.list`。
5. **阶段 1d — reply-suggestions tracer bullet**：GET `/status` → `metadata.read`；POST `/` / `/draft-rewrite` / `/events` → 新增 `replySuggestions.suggest` / `.rewrite` / `.event`（capability `message.write`，surface `rest`）；PUT `/debug-log` → 新增 `settings.manage`（Owner）。Reader 只读 status；Writer/Owner 可用 chips/Polish/events。
6. **阶段 1e — 冻结清单**：把尚未迁移的 mount 逐条列入 `PENDING_ROUTE_DEFINITIONS`（settings、observation、cockpit cards、assets、git、architecture、user、notices、system、oauth、diagnostics、maintenance、plugins、worktrees、taskmaster、voice、browser-use、remote-access、scheduled-messages、session-hosts、liaison、debug-agent、notifications），每条写“为什么暂留 + 阶段 2 的跟进任务”；检查器只允许这些列出的未分类路由存在。
7. **阶段 1f — 可观测性与棘轮**：`rest-gate` 对 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` 写一条结构化日志（method + path，不含 secret）并计数；更新 `docs/security/shared-instance-entry-audit.md` / `shared-instance-entry-inventory.json`、`permission-ratchet.mjs` 的 counts/pins、`scripts/suite-duration-baseline.tsv`（新测试文件）、必要的 architecture/import-cycle 基线。
8. **验证**：未认证探针全部 401 而非 403 UNCLASSIFIED；Writer 正控与 Reader 负控；单用户模式无 gate；`npm run typecheck`、相关测试、ratchet、`git diff --check`、`anti-drift-touches-check` 全绿；不重启生产，证据写回任务。

## AC

- [x] AC1（阶段 0 无行为变化）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` 退出 0；`npm run typecheck` 退出 0。证明对象/端口抽取后现有 shared-instance 行为未变。
- [x] AC2（覆盖检查器正臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-route-coverage.test.ts` 退出 0；测试真实遍历 `providerRoutes`、`approvals` 子路由、`agy-profile-session-routes` 与 reply-suggestions 路由，断言每条实际路由解析到非 null operation 或显式 public；`PENDING_ROUTE_DEFINITIONS` 的每个 mount 都有原因与阶段 2 跟进。
- [x] AC3（负控）：在 fixture 中临时加入一条未定义路由（例如 `POST /api/providers/fixture/unclassified`）后，同一 coverage 测试/检查器退出 1 并点名该路由；恢复后 exit 0。证明不是恒绿。
- [x] AC4（provider tracer bullet 运行时）：未认证时 `GET/POST /api/providers/claude/sessions/probe/active-model`、`POST .../active-effort`、`PUT .../lifecycle-mode`、`POST .../service-profile`、`GET /api/providers/claude/approvals`、`POST .../approvals/probe/decision` 全部返回 401 `SHARED_INSTANCE_UNAUTHENTICATED`，不再是 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`；贴 curl 命令与响应体。
- [x] AC5（Writer/Reader 矩阵）：隔离 shared-instance server 上，Writer（cookie + CSRF）对 active-model GET/POST、active-effort、lifecycle-mode、service-profile、approvals 列表/decision 返回非 403；Reader 对这些写路由返回 403 `SHARED_INSTANCE_FORBIDDEN`；Reader 对 GET active-model/approvals 的只读请求按白名单返回 200。贴角色、请求、状态码。
- [x] AC6（reply-suggestions tracer bullet）：未认证 `GET /api/reply-suggestions/status`、`POST /api/reply-suggestions`、`POST /api/reply-suggestions/draft-rewrite`、`POST /api/reply-suggestions/events`、`PUT /api/reply-suggestions/debug-log` 返回 401 而非 403 UNCLASSIFIED；Writer/Owner 的 chips/Polish/events 返回非 403（上游成功或应用级错误），Reader 写返回 403 `SHARED_INSTANCE_FORBIDDEN`、Reader status 200。
- [x] AC7（单用户与门禁）：`SHARED_INSTANCE` 未设置时 `server/modules/auth/tests/shared-instance-single-user.test.ts` 及现有 `/api` 测试退出 0，gate 不挂载；`node scripts/shared-instance/permission-ratchet.mjs --check` 与 `node scripts/shared-instance/entry-audit.mjs --check` 退出 0；`scripts/suite-duration-baseline.tsv` 覆盖新测试文件；`git diff --check` 退出 0。
- [x] AC8（可观测性与落地）：未分类拒绝产生一条 method+path 的结构化日志且无 secret（测试断言）；`anti-drift-touches-check --task gap-shared-instance-route-definition-registry --merge-target develop` 报告所有实际改动文件都在 Touches 内；任务 Evidence 记录构建 SHA、命令、读数和“未重启生产”。

## DoD

在真实 shared-instance UI/HTTP 客户端上以 Writer（或 Owner）登录：切换模型（GET+POST active-model）、修改 effort/lifecycle、打开审批列表并提交 decision、触发 chips 与 Polish，全部不再出现 `ROUTE_UNCLASSIFIED`；Reader 浏览白名单 200、写入口得到 `SHARED_INSTANCE_FORBIDDEN` 而非未分类 403。运行覆盖检查器：在 fixture 中加一条未分类路由时确实红并点名，恢复后绿；`PENDING_ROUTE_DEFINITIONS` 如实列出未迁移 mount 与阶段 2 跟进。单用户模式行为不变；不重启生产。以上读数、命令、构建 SHA 与文件清单写进本任务 Evidence，不以“测试存在”代替真实操作。

## Touches

- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/gate.ts
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/shared-instance/rest-gate.ts
- server/modules/auth/shared-instance/entry-gate.ts
- server/modules/auth/shared-instance/ws-gate.ts
- server/modules/auth/shared-instance/mcp-gate.ts
- server/modules/auth/shared-instance/route-definition.ts (new)
- server/modules/auth/shared-instance/route-registry.ts (new)
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/auth/auth.middleware.ts
- server/modules/auth/index.ts
- server/http-routes-wiring.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/approvals.routes.ts
- server/modules/providers/agy/agy-profile-session-routes.ts
- server/modules/reply-suggestions/reply-suggestions.routes.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts
- server/modules/auth/tests/shared-instance-contract.test.ts
- server/modules/auth/tests/shared-instance-route-coverage.test.ts (new)
- server/modules/auth/tests/shared-instance-single-user.test.ts
- scripts/shared-instance/writer-role-probe.mjs
- scripts/shared-instance/permission-ratchet.mjs
- scripts/shared-instance/entry-audit.mjs
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/server-import-cycle-budget.baseline.json
- docs/security/shared-instance-entry-audit.md
- docs/security/shared-instance-entry-inventory.json
- tasks/gap-shared-instance-route-definition-registry.md

## ADR-007 暗轴记录

- 该轴仍暗,理由:本任务只做 shared-instance 路由定义/注册表与两条 tracer bullet 的授权分类，不新增产品域；落地时以 architecture-ratchet 与 server-import-cycle-budget 的实测读数为准，不预填未经测量的 L_D/L_G 数字。

## Evidence

- 代码 SHA：worktree HEAD `55b5246b3`（实现提交 `645d0b753`，base develop `8b9056cd2`）。生产实例构建 `41919f77` 未改动，**未重启生产**。
- 文件清单（`git diff --name-only develop...HEAD`）：`server/modules/auth/shared-instance/route-definition.ts`(new)、`route-registry.ts`(new)、`rest-inventory.ts`、`rest-gate.ts`、`contract.ts`、`server/modules/auth/tests/shared-instance-route-coverage.test.ts`(new)、`shared-instance-rest.test.ts`、`shared-instance-contract.test.ts`、`scripts/suite-duration-baseline.tsv`。
- AC1：rest + writer 两个 criterion → **15 pass / 0 fail, exit 0**；`npm run typecheck` → **exit 0**（root + server + scripts 三个 project）。
- AC2：coverage criterion → **3 pass / 0 fail, exit 0**。真实 router stack 遍历到 40 条 provider 路由（含 `GET/POST /:provider/approvals`、`POST /:provider/approvals/:requestId/decision`、`POST /:provider/sessions/:sessionId/service-profile`）与 5 条 reply-suggestions 路由；每条解析到已声明 operation，且与运行时 `matchRestRoute` 的 operation/class/surface 一致；`PENDING_ROUTE_DEFINITIONS` 25 个 mount 均有 reason + phase 2 follow-up。
- AC3（负控）：`SHARED_INSTANCE_ROUTE_COVERAGE_FIXTURE=1 npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-route-coverage.test.ts` → **exit 1**，`AssertionError: unregistered route POST /api/providers/fixture/unclassified`；去掉环境变量 → **exit 0**。
- AC4（隔离 gate server 的 curl）：`GET/POST /api/providers/claude/sessions/probe/active-model`、`POST .../active-effort`、`PUT .../lifecycle-mode`、`POST .../service-profile`、`GET /api/providers/claude/approvals`、`POST .../approvals/probe/decision` 全部 `HTTP 401 {"success":false,"error":{"code":"SHARED_INSTANCE_UNAUTHENTICATED","message":"Authentication required"}}`，不再是 403 ROUTE_UNCLASSIFIED。
- AC5（隔离 server，cookie + X-CSRF-Token）：Writer 对 active-model GET/POST、active-effort、lifecycle-mode、service-profile、approvals decision 均 **200**；Reader 对同一批写均 **403 SHARED_INSTANCE_FORBIDDEN**；Reader GET active-model/approvals 均 **200**。
- AC6：未认证 5 条 reply-suggestions 路由均 **401 UNAUTHENTICATED**；Writer POST `/`、`/draft-rewrite`、`/events` 均 **200**；Reader 同名写均 **403 SHARED_INSTANCE_FORBIDDEN**；Reader/Writer GET `/status` 均 **200**；Owner PUT `/debug-log` **200**，Writer **403**。
- AC7：single-user criterion **3 pass, exit 0**；`permission-ratchet --check` **exit 0**（117 entries, unclassified=0）；`entry-audit --check` **exit 0**（117 entries）；duration baseline 已追加 `shared-instance-route-coverage.test.ts`，`quay-test-script.test.ts` **25 pass exit 0**；`git diff --check` **exit 0**。
- AC8：REST criterion 断言恰好一条 `[shared-instance] route-unclassified {"method":"POST","path":"/api/fixture-unclassified","count":N}`，且日志不含 cookie / CSRF secret；`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` → **26 pass / 0 fail, exit 0**（新增文件均 ≤260 行、同目录 import，无新目录/SCC）。`registry-bare-filename-scan --check` exit 1 是已知 non-quay workspace 的 known-sample 缺失（`plugin/scripts/quay-deliver.ts` 不存在）→ not-applicable，不是本任务 bare-pin。
