---
id: shared-instance-mcp-remote-proxy-authorization
title: MU-06 MCP/远程/代理/隐式入口授权：工具与隧道按 Principal 判定，Reader 只读，未分类默认拒绝
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-06
depends_on:
  - shared-instance-principal-capability-contract
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-533
---
## Proposal

MCP 与远程入口是 Write-capable 的旁路：`/mcp` 的工具注册表包含 `session_send`、`session_create`、`session_interrupt`、`project_create` 等写工具，`server/modules/cli/connector.tunnel.ts` 与 `server/modules/websocket/services/transport/plugin-websocket-proxy.service.ts` 提供隧道/代理，`server/modules/cloud/remote-access.service.ts` 与 `remote-access-policy.service.ts` 提供远程访问，debug control plane 在开关打开时也会挂载。现有 scope 检查是 token 级，不是 Principal 角色级；Reader 只要拿到任一有效 token 就可能调用写工具。

本任务把统一 Gate 接到所有非 REST/WS 的 MCP/远程/代理/隐式入口：工具按语义分类、token 绑定 Principal、Reader 只允许只读工具与只读远程面，写工具/代理写/隧道启动在 handler 之前拒绝。单用户模式（shared 关闭）保持现有 OAuth/PAT 行为。

## Plan

1. `mcp-capability-table.ts`：MCP tool name → capability；只读（projects_list/sessions_list/session_get/session_read 等）vs 写/控制（session_send/session_create/session_interrupt/session_start/session_close/session_cancel_queued/project_create 等）。未登记工具默认拒绝。
2. 修订 `mcp-gateway.transport.ts` / `mcp-gateway.gate.ts`：在工具调用进入 handler 前解析 Principal 并调用 MU-02 `authorize`；拒绝以现有 MCP 错误信封返回稳定 code；审计记录 actor/role/tool/result（与 MU-09 账本对接，不重复实现账本）。
3. 远程入口：`remote-access-policy.service.ts` / `remote-access.service.ts` 的读写入口按 capability 判定；Reader 仅只读查询，隧道/转发/启动类操作拒绝。
4. 代理入口：`plugin-websocket-proxy.service.ts` 的 upgrade 与消息按 capability 判定；Reader 不允许代理写/端口转发类动作。
5. 隐式入口：debug control plane、浏览器使用 MCP、scheduled-message 触发等，在挂载或调用时要求已分类；未分类默认拒绝。
6. 测试 `shared-instance-mcp-remote.test.ts`：真实 MCP 调用/远程 HTTP/代理升级；Reader 只读工具成功、写工具拒绝且无副作用；Writer 既有工具成功；Owner 管理类成功；未知工具拒绝；single-user 模式 OAuth/PAT 行为不变。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-mcp-remote.test.ts` 退出 0；覆盖 MCP 只读工具 Reader 成功、写/控制工具 Reader 拒绝、Writer 成功、Owner 管理成功、未知工具拒绝。
- [ ] AC2：拒绝在工具 handler 之前：会话/项目/运行/文件计数不变；MCP 错误信封稳定且不含内部路径或 secret；审计有对应拒绝记录。
- [ ] AC3：远程与代理入口：Reader 的远程写、隧道/端口转发、代理写与代理消息均被拒绝；Writer 的既有远程/代理能力保留；未分类入口默认拒绝。
- [ ] AC4：token 绑定 Principal：CLI/MCP token 解析出的 userId/role 每次请求从账号存储读取；禁用/降权后旧 token 下一请求失效（与 MU-03/AC-535 一致）。
- [ ] AC5：单一 Gate：MCP/远程/代理模块不直接比较角色；都经 MU-02 `authorize`；`classification-ratchet --check` 对 family=mcp/proxy/implicit-start 的 entry 有映射。
- [ ] AC6：单用户无回归：shared 关闭时现有 `/mcp` OAuth/PAT 测试与远程访问测试不变；`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：真实 MCP 工具调用、远程 HTTP 与代理升级被驱动；拒绝来自服务端 handler 之前，不是只测分类表。
- Reader 不能经 MCP/远程/代理/隐式启动执行写操作；Writer 保留既有能力；Owner 可管理。
- 未分类工具/入口默认拒绝，并与 MU-02 棘轮同源。

## Touches

- tasks/shared-instance-mcp-remote-proxy-authorization.md
- server/modules/auth/authorization/mcp-capability-table.ts (new)
- server/modules/auth/authorization/entry-authorization.middleware.ts (new)
- server/modules/auth/authorization/index.ts
- server/modules/mcp-gateway/mcp-gateway.transport.ts
- server/modules/mcp-gateway/mcp-gateway.gate.ts
- server/modules/mcp-gateway/mcp-tool-annotations.ts
- server/modules/mcp-gateway/index.ts
- server/mcp-gateway-oauth-wiring.ts
- server/modules/websocket/services/transport/plugin-websocket-proxy.service.ts
- server/modules/cloud/remote-access-policy.service.ts
- server/modules/cloud/remote-access.service.ts
- server/modules/auth/tests/shared-instance-mcp-remote.test.ts (new)
