---
id: gap-shared-instance-github-account-auth
title: Shared Instance 现有账户支持 GitHub 绑定与登录
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - github
parent: null
children: []
extra:
  schema: execution
---
## Proposal

为 Cloudpit Shared Instance 增加 GitHub OAuth 登录方式，并允许已登录的本地 Cloudpit 账户自行绑定/解绑 GitHub 身份。第一阶段只允许映射到已存在且 active 的本地账户：账户仍由 Owner 创建并分配 `reader` / `writer` / `owner` 角色；GitHub 登录不得自动创建 Cloudpit 用户、升级角色或按 GitHub username/email 自动关联。OAuth 成功后以本地 `users.id` 为唯一授权主体，复用现有 shared session cookie、CSRF、角色 gate、禁用与 session-version 撤销语义；用户名/密码登录继续可用。GitHub access token 只在服务端交换与读取 GitHub 当前用户身份的请求期间存在于内存，不持久化到 `user_credentials` 或其他表。

当前本地登录由 `POST /api/shared-instance/login` 调用 `sessions.login(username,password)`；session 以 Cloudpit 本地用户 id 签发，解析时实时读取角色、状态和 `session_version`。`users.password_hash` 仍是 NOT NULL，Owner 创建账户要求用户名、密码和角色。GitHub token repository 是 GitHub API 凭据存储，不是身份映射。新实现必须保持这些约束，不把 MCP OAuth 授权服务器复用成 GitHub OAuth client。

建议新增独立 GitHub 身份映射表，以 `(provider, provider_subject)` 唯一映射到本地 `user_id`；GitHub 数字 user id 是 subject，GitHub username 只作展示值。新增独立短期 OAuth attempt 存储，至少记录 state 哈希、purpose（login/bind）、绑定账户（bind 时）、PKCE verifier、到期时间；state 只能原子消费一次，过期数据可被清理，bind callback 还需确认当前 session 仍是发起绑定的 active 本地账户。回调成功后由 session service 给本地账户签发 cookie+CSRF；绑定回调只写身份映射，不替换当前角色或本地账户。OAuth provider HTTP 交互应可注入，测试不依赖真实 GitHub。

## Plan

1. 在数据库 schema/migrations 中加入身份映射和独立 OAuth attempt 表；迁移幂等，身份唯一性由数据库约束保证，attempt 通过事务/条件更新实现单次消费并按时过期清理。添加窄 repository API，不复用 `user_credentials`。
2. 在 shared-instance auth 模块加入 GitHub OAuth 应用服务和可注入 GitHub HTTP client：生成/校验 state 与 PKCE、交换 code、读取 GitHub `/user` 的稳定 subject、处理冲突；不请求/保存不必要的 GitHub API token。OAuth client id/secret 从专用服务端配置读取，callback origin 从受信任的 Cloudpit public origin/config 读取，不接受请求 Host 或任意 return URL 来构造回调地址。
3. 在 shared-instance 身份路由挂载 login start、authenticated+CSRF 的 bind start、callback、当前绑定查询与解绑。callback 按一次性 attempt purpose 分支；login 只找已绑定的 active 本地账户，bind 只绑定发起绑定的同一 active 本地账户；任何失败都不能创建用户或发 session。回调 redirect 只使用固定本地 SPA 路径，不接受 open redirect。
4. 在登录页加入 GitHub 登录入口，在 Account 设置加入绑定状态、绑定/解绑动作和错误反馈；补全所有受影响 locale 的 auth/settings 文案。保留用户名/密码登录、Owner 用户管理和现有 CSRF 处理。
5. 用临时 SQLite + 真实 Cloudpit HTTP router + 注入的 GitHub upstream transport 验证 end-to-end 登录/绑定行为；补独立 UI 和迁移测试，再跑 scoped typecheck 与已有 shared-instance 回归。

## AC

- [x] 新增的数据库集成测试证明：身份映射 `(provider, provider_subject)` 不可重复且一条 GitHub subject 不可关联两个本地账户；新鲜库与旧库迁移后均可用，连续执行迁移不重复建表/报错；OAuth attempt 有明确 expiry，过期 attempt 拒绝消费，成功消费后第二次消费失败。运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/shared-instance-github-identities.test.ts`，退出 0，并在 Evidence 记录 tests/pass/fail 数。
- [x] 新增的 shared-instance auth HTTP 测试用真实本地 SQLite、真实 router/session service 与注入 upstream transport 证明：已有 active 本地账户完成 GitHub OAuth 后收到 `cp_shared_session` 和 CSRF token，`GET /api/shared-instance/session` 解析出的 userId/role 是本地账户的；Owner 创建的 Reader/Writer/Owner 绑定后角色不变。运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-auth.test.ts`，退出 0，并记录各角色与 HTTP/status 读数。
- [x] 同一 HTTP 测试证明负臂：未绑定 subject 登录拒绝且 users 行数不变；GitHub username/email 与另一个 Cloudpit 用户相同但 subject 未绑定时不合并；已绑定到别的账户的 subject 冲突拒绝；disabled 本地账户不能登录；state 篡改、过期、purpose 不符和重放均拒绝；绑定 callback 的本地 session 已失效或 userId 不符时不写 mapping。逐项记录 HTTP 状态/错误码及写前写后 user/mapping/attempt 行数。
- [x] 同一测试证明 GitHub token 没有持久化：成功 login 和 bind 前后，`user_credentials` 无新增行，身份表不包含 token 字段/值；一次性 attempt 被消费后不能再用。证明登录只接受已有 mapping，不调用任何 account create 路径。
- [x] 登录 UI 测试证明 Shared Instance 登录页能启动 GitHub login，OAuth callback 失败展示可恢复错误，回调成功回到 app 并采用服务端本地身份；Account 设置测试证明用户能查看自己的绑定状态并发起 bind/unbind，Reader/Writer/Owner 均不能通过改请求目标解绑他人身份。运行 `npx vitest run src/modules/auth/tests/shared-instance-github-login-ui.test.tsx src/modules/settings/tests/shared-instance-github-link-ui.test.tsx`，退出 0。
- [x] 保持本地密码登录、Owner 创建账户和 Shared Instance 当前 CSRF/角色/禁用/撤销行为：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts server/modules/auth/tests/shared-instance-accounts.test.ts server/modules/auth/tests/shared-instance-revocation.test.ts server/modules/auth/tests/shared-instance-route-coverage.test.ts` 退出 0；`npm run typecheck` 退出 0。
- [x] 所有新增路由被 shared-instance identity route inventory 明确覆盖；匿名仅可访问 OAuth login start/callback，bind/query/unbind 均需本地 session，unsafe bind/unbind 需 CSRF；route-coverage 测试对真实挂载路由逐项核对，不靠前端隐藏按钮代替服务端拒绝。

## Evidence

实现提交：`task/gap-shared-instance-github-account-auth` 上的 `00681688e`。

- AC-1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/shared-instance-github-identities.test.ts` → tests 4 / pass 4 / fail 0。新鲜库与旧库（先 `INIT_SCHEMA_SQL` 再迁移）均可用；第二次迁移不重复建表、不报错且保留数据；subject 唯一与 account 唯一由 DB 约束拒绝；过期 attempt 拒绝消费、成功消费后重放失败；两表均无 token/secret/credential 列。
- AC-2 / AC-3 / AC-7：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-auth.test.ts` → tests 7 / pass 7 / fail 0。登录：reader/writer/owner 各 302 → `cp_shared_session`，session userId = 本地 users.id（3/2/1），role reader/writer/owner 保持不变。拒绝：未绑定 subject `not_linked`（users 4→4，mappings 3→3）；GitHub username 与既有用户相同但 subject 未绑定 `not_linked`；bind 的 subject 已绑别的账户 `conflict`；disabled 本地账户 `account_inactive`；state 篡改/过期/重放 `invalid_state`、purpose 非法 `purpose`；bind callback 无 session / 他人 session / stale session 分别 `session_required` / `session_mismatch` / `session_required`，mappings 3→3。unlink 携带伪造 target 只删除调用者自身 mapping，owner mapping 不变；解绑后该 subject 登录 `not_linked`。路由：真实挂载表含 5 条 GitHub 路由，匿名 login start/callback 302、bind/link/unlink 401，无 CSRF 的 bind/unlink 403。
- AC-4：同一运行 — login 与 bind 前后 `user_credentials` 0→0、`users` 4→4（无 account create），身份行只存 provider/username；无任何 GitHub token 列或值。
- AC-5：`npx vitest run src/modules/auth/tests/shared-instance-github-login-ui.test.tsx src/modules/settings/tests/shared-instance-github-link-ui.test.tsx` → 2 files / 9 tests pass。GitHub 入口 href 指向 login start；`?github=error` 展示可恢复 alert 且用户名/密码仍可用；session probe 采用服务端本地身份/角色；Account 对 reader/writer/owner 均显示自身绑定，connect 带 CSRF POST 并跳转到返回的 authorize URL，unlink 带 CSRF POST 且请求体不带 target 账户 id。
- AC-6：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts server/modules/auth/tests/shared-instance-accounts.test.ts server/modules/auth/tests/shared-instance-revocation.test.ts server/modules/auth/tests/shared-instance-route-coverage.test.ts` → tests 19 / pass 19 / fail 0。`npm run typecheck` → exit 0。
- 架构仪器：`server/shared/tests/server-import-cycle-budget.test.ts` 16/16 pass（含目录环/files SCC 判据）；`server/shared/tests/architecture-ratchet.test.ts` 10/10 pass（新文件 ≤260 行，`migrations.ts` 保持 1444 行 pin，grandfathered 总行数不变）。

## ADR-007 暗轴记录

- L_G server-import-cycle-budget: file_sccs=0
- L_D 该轴仍暗,理由:本任务为 auth/数据库功能落地，未改动声明的层依赖规则

## DoD

真实 Cloudpit Shared Instance HTTP 流程已从 OAuth start 经一次性 state/PKCE、GitHub 身份解析、已有本地身份映射、session 签发走通；绑定流程操作真实 SQLite mapping，解绑后该 GitHub subject 无法继续登录；拒绝路径真实保持 users/roles/session 数据不变。GitHub upstream 只在测试中注入，验证断言仍经过生产 router、session issuer、repository 与迁移；没有用 fixtures 单独调用纯函数冒充登录落地。

所有 AC 在最终提交上有可复现命令和原始读数；既有用户名密码登录与 shared-instance 授权回归保持通过。GitHub access token 不落盘；OAuth attempt 是独立、短期、一次性存储；无自动账户创建、username/email 自动合并或角色来源漂移。

## Touches

- `server/modules/database/schema.ts`
- `server/modules/database/migrations.ts`
- `server/modules/database/index.ts`
- `server/modules/database/repositories/auth/github-identities.ts` (new)
- `server/modules/database/tests/shared-instance-github-identities.test.ts` (new)
- `server/modules/auth/shared-instance/github-auth.ts` (new)
- `server/modules/auth/shared-instance/github-routes.ts` (new)
- `server/modules/auth/auth.routes.ts`
- `server/modules/auth/shared-instance-rest-wiring.ts`
- `server/modules/auth/shared-instance/sessions.ts`
- `server/modules/auth/shared-instance/rest-inventory.ts`
- `server/modules/auth/tests/shared-instance-github-auth.test.ts` (new)
- `src/modules/auth/index.ts`
- `src/modules/auth/LoginForm.tsx`
- `src/modules/auth/shared-instance/sharedInstanceSession.ts`
- `src/modules/auth/shared-instance/sharedInstanceGithub.ts` (new)
- `src/modules/auth/tests/shared-instance-github-login-ui.test.tsx` (new)
- `src/modules/settings/tabs/AccountSettingsTab.tsx`
- `src/modules/settings/tabs/AccountGithubLinkSection.tsx` (new)
- `src/modules/settings/tests/shared-instance-github-link-ui.test.tsx` (new)
- `scripts/suite-duration-baseline.tsv`
- `src/modules/i18n/locales/de/auth.json`
- `src/modules/i18n/locales/de/settings.json`
- `src/modules/i18n/locales/en/auth.json`
- `src/modules/i18n/locales/en/settings.json`
- `src/modules/i18n/locales/es/auth.json`
- `src/modules/i18n/locales/es/settings.json`
- `src/modules/i18n/locales/fr/auth.json`
- `src/modules/i18n/locales/fr/settings.json`
- `src/modules/i18n/locales/id/auth.json`
- `src/modules/i18n/locales/id/settings.json`
- `src/modules/i18n/locales/it/auth.json`
- `src/modules/i18n/locales/it/settings.json`
- `src/modules/i18n/locales/ja/auth.json`
- `src/modules/i18n/locales/ja/settings.json`
- `src/modules/i18n/locales/ko/auth.json`
- `src/modules/i18n/locales/ko/settings.json`
- `src/modules/i18n/locales/ru/auth.json`
- `src/modules/i18n/locales/ru/settings.json`
- `src/modules/i18n/locales/tr/auth.json`
- `src/modules/i18n/locales/tr/settings.json`
- `src/modules/i18n/locales/zh-CN/auth.json`
- `src/modules/i18n/locales/zh-CN/settings.json`
- `src/modules/i18n/locales/zh-TW/auth.json`
- `src/modules/i18n/locales/zh-TW/settings.json`
- `tasks/gap-shared-instance-github-account-auth.md`
