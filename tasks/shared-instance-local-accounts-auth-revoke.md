---
id: shared-instance-local-accounts-auth-revoke
title: MU-03 Shared Instance 本地账号认证：Owner 创建、密码哈希、Cookie/CSRF、CLI/MCP token 绑定与即时撤权
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-03
depends_on:
  - shared-instance-principal-capability-contract
goal_ac: AC-532
---
## Proposal

现有认证是单用户 OSS 形状：`server/modules/auth/auth.service.ts` 的 `hasUsers()/register()` 允许首个用户自助注册，浏览器与 CLI 使用同一 JWT bearer；`userDb` 只有 `is_active`，没有角色，也没有 Cookie/CSRF。Shared Instance 需要：Owner 创建本地账号、关闭开放注册、密码安全哈希、浏览器 httpOnly Cookie + CSRF、CLI/MCP token 绑定到具体 Principal，并保证禁用/吊销/降权在下一次请求即时生效。

本任务只实现账号、认证与撤权这一层，并把角色暴露为 MU-02 的 Principal；不实现各入口授权（MU-04/05/06），不改默认单用户行为，不切换生产认证配置，不重启生产。

## Plan

1. `server/modules/auth/shared-instance/shared-instance.mode.ts`：显式启用开关（env/config 读取一次，默认关闭）。关闭时所有新逻辑短路，现有单用户路径逐字不变。
2. `shared-accounts.service.ts`：Owner-only 的创建/禁用/启用/改角色/重置密码；shared 模式下注册接口不可自助创建 Owner，首个 Owner 由显式引导命令/种子创建；密码使用 bcrypt cost 12，数据库只存哈希。
3. `shared-session.service.ts` + `shared-csrf.middleware.ts`：登录签发 httpOnly、SameSite=Lax、HTTPS 下 Secure 的会话 Cookie；状态变更请求要求 double-submit CSRF token；logout 清除会话。CLI/MCP bearer token 继续可用，但必须解析到同一个 Principal（token 行含 user_id，角色每次从 users 表读取）。
4. 扩展 `server/modules/database/schema.ts` 与 `migrations.ts`：users 增加 role（owner/writer/reader，默认按迁移策略映射既有用户为 owner）与会话/撤回字段；迁移幂等、可重入、不删旧数据。
5. `auth.middleware.ts`：每次请求重新读取 user（存在、is_active、role），不把角色永久固化在 JWT 里；禁用/吊销/降权后下一次请求即拒绝。WS/MCP 复用同一解析结果（接线由 MU-05/06 完成）。
6. 测试：`shared-instance-roles.test.ts`（三角色创建/登录/隔离、无开放注册、哈希非明文、CSRF）与 `shared-instance-revocation.test.ts`（cookie/token 下一请求失效、降权生效、无副作用）。
7. 单用户回归：shared 模式关闭时 `needsSetup/register/login` 行为与现在一致。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-roles.test.ts` 退出 0；覆盖 Owner 创建 Reader/Writer、三角色各自登录、会话互不串号、shared 模式下无自助注册入口、密码哈希非明文、状态变更缺少 CSRF 被拒。
- [ ] AC2：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-revocation.test.ts` 退出 0；覆盖禁用/吊销/降权后已有 Cookie 与 CLI/MCP token 在下一次请求被拒、被撤权 Principal 的写操作无副作用、重新启用后按新角色生效。
- [ ] AC3：密码以 bcrypt cost ≥12 哈希；对数据库文件做字节检查，测试账号明文密码不出现；JWT/日志/响应不包含密码或 token 原文。
- [ ] AC4：迁移幂等：连续运行两次不报错、不重复加列、不丢用户；既有单用户映射为 owner 且旧密码仍可登录。
- [ ] AC5：单用户默认无回归：shared-instance 关闭时，`/api/auth/status`、register/login、`authenticateToken` 与现有测试行为不变；不要求 Cookie/CSRF/角色。
- [ ] AC6：`npx tsc --noEmit -p server/tsconfig.json` 退出 0；新增文件不超过 260 行；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：真实 HTTP 登录/拒绝路径被测试驱动；撤权证据来自下一次请求的真实拒绝，不是只在服务层调用一次函数。
- Owner 是唯一账号管理入口；shared 模式不存在开放注册；单用户模式保持黄金基准。
- 角色/状态每次请求从库读取，撤权即时生效；没有“等 token 过期”的窗口被写成实现。

## Touches

- tasks/shared-instance-local-accounts-auth-revoke.md
- server/modules/auth/shared-instance/shared-instance.mode.ts (new)
- server/modules/auth/shared-instance/shared-accounts.service.ts (new)
- server/modules/auth/shared-instance/shared-session.service.ts (new)
- server/modules/auth/shared-instance/shared-csrf.middleware.ts (new)
- server/modules/auth/shared-instance/index.ts (new)
- server/modules/auth/auth.routes.ts
- server/modules/auth/auth.service.ts
- server/modules/auth/auth.middleware.ts
- server/modules/auth/auth.module.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/modules/database/repositories/auth/users.ts
- server/modules/auth/tests/shared-instance-roles.test.ts (new)
- server/modules/auth/tests/shared-instance-revocation.test.ts (new)
