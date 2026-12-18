---
id: shared-instance-rest-authorization
title: MU-04 REST 授权：所有 /api 写入口经统一 Gate 拒绝 Reader，Writer 保留既有能力，未分类默认拒绝
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-04
depends_on:
  - shared-instance-principal-capability-contract
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-533
---
## Proposal

REST 是当前最大的写入口面：`server/http-routes-wiring.ts` 逐个挂载了 file-tree、projects、git、worktrees、taskmaster、commands、oauth clients、user、plugins、browser-use、liaison、scheduled-messages、remote-access、sessions/activity、voice 等路由。现状只有 `authenticateToken`（是否登录），没有“这个 Principal 能不能做这个语义动作”的判断。Reader 的写拒绝若只做在 UI 或少数路由，必然漏掉 `POST/PUT/PATCH/DELETE` 的某个挂载。

本任务把 MU-02 的 Authorization Gate 接到 REST 的单一中间件：按 method + 挂载/路径映射到 capability，拒绝发生在 handler 之前；未分类路径默认拒绝。不实现 WS/MCP（MU-05/06），不改变单用户模式。

## Plan

1. `server/modules/auth/authorization/rest-capability-table.ts`：以 MU-01 的 REST 入口清单为输入，建立 method + mount/path → capability 的唯一表；Reader 仅 `project.read`、`session.read`、`transcript.read`、`metadata.read` 等白名单；写方法默认 `*.write`。
2. `rest-authorization.middleware.ts`：解析当前 Principal（shared 模式）→ 查表 → `authorize`；未分类返回 403 `AUTHORIZATION_UNCLASSIFIED`，已分类但拒绝返回 403 `AUTHORIZATION_DENIED`。拒绝必须在任何业务 handler/数据库写入之前。
3. 在 `server/http-routes-wiring.ts` 的 `/api` 层挂载一次该中间件（不是每个 router 各写一份）；共享模式关闭时直接放行，保持现有单用户行为。
4. OAuth/`/mcp` 等非 `/api` 挂载由 MU-06 处理；本任务只对 `/api` REST 面负责，并在文档中写明边界。
5. 测试 `shared-instance-rest.test.ts`：真实 HTTP 请求 + 测试 Principal；对每个写方法族（projects 创建、file-tree 写、git 写、commands、scheduled-messages、remote-access）验证 Reader 403 且 handler 调用计数 0/DB 行数不变；Writer 同请求 2xx；Owner 账号路由放行；未知路径 403。
6. 单用户回归用例：shared 关闭时同一请求不因新中间件改变状态码。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts` 退出 0；覆盖 Reader 的 GET 白名单成功与至少 6 个写入口族的 403，Writer 同请求成功，Owner 专属路由成功。
- [ ] AC2：拒绝发生在 handler 之前：测试用 handler 计数/数据库行数断言副作用为 0；403 响应含稳定错误码但不含内部路径、token 或用户敏感信息。
- [ ] AC3：未分类 REST 入口默认拒绝：测试注入一条未登记路径返回 403 `AUTHORIZATION_UNCLASSIFIED`；MU-01 清单中 family=rest 的每个 entry 都有表项，`classification-ratchet --check` 仍退出 0。
- [ ] AC4：单一接线：`server/http-routes-wiring.ts` 不出现逐路由的角色比较；中间件只调用 MU-02 的 `authorize`，没有第二份 Reader 白名单。
- [ ] AC5：单用户默认无回归：shared-instance 关闭时，现有 REST 测试与至少一条真实读/写请求的状态码不变；不要求 Cookie/CSRF/角色。
- [ ] AC6：`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：真实 HTTP 请求穿过 Express 栈被授权中间件判定，拒绝由服务端产生；不是只测表函数。
- Reader 的所有 REST 写入口在服务端被拒且有“无副作用”读数；Writer 保留既有能力；Owner 账号管理可用。
- 未分类 REST 入口默认拒绝，并与 MU-02 棘轮同源。

## Touches

- tasks/shared-instance-rest-authorization.md
- server/modules/auth/authorization/rest-capability-table.ts (new)
- server/modules/auth/authorization/rest-authorization.middleware.ts (new)
- server/modules/auth/authorization/index.ts
- server/http-routes-wiring.ts
- server/modules/auth/tests/shared-instance-rest.test.ts (new)
