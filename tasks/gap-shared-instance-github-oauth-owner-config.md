---
id: gap-shared-instance-github-oauth-owner-config
title: Shared Instance GitHub OAuth：Owner 在 Web 配置 + 首次绑定回调证明
status: ready
labels:
  - gap
  - shared-instance
  - auth
  - github
  - settings
  - ui
  - security
parent: null
children: []
extra:
  schema: execution
---
## Proposal

当前 Shared Instance 的 GitHub OAuth 只能在启动前通过环境变量配置（`SHARED_INSTANCE_GITHUB_CLIENT_ID` / `_CLIENT_SECRET` / `_PUBLIC_ORIGIN`），Web 页面没有任何入口，也没有文档。线上实例（`cloudpit-server.service`，PID 3748118，`:3001`）只有 `SHARED_INSTANCE=1`，进程环境缺这三个变量：`GET /api/shared-instance/github/login/start` 实测 302 到 `/?github=error&reason=not_configured`；`POST /api/shared-instance/github/bind/start` 在已登录+CSRF 时返回 503 `SHARED_INSTANCE_GITHUB_NOT_CONFIGURED`。前端把任何非 2xx 折叠成通用 `account.githubError`，所以用户只看到 "GitHub action failed. Please try again."。本任务要把这条配置变成 Owner 在 Settings → Account 页面即可完成的操作，并且服务端保存后立即生效、不需要重启（该 server 与全部 Claude 会话共享 PGID，重启会中断所有会话）。

配置必须由 `settings.manage`（Owner，capability `account.manage`）授权，不能打开 `/api/settings` 在 shared 模式下的写入面：`rest-inventory.ts:164-165` 目前对除 `GET /features` 外的所有 settings 路径默认 `operation: null`，`route-definition.ts:142` 明确写着 settings 写入留待 phase 2。GitHub OAuth 路由已经挂在 `/api/shared-instance` 身份路由器下（自证身份的 public mount），把配置路由放在同一 router、复用 `accounts.requireOwner(actor, 'settings.manage')` 是改动面最小的路径。

存储复用仓库既有的“Cloudpit 设置文档 + 只写 secret 文件”模式（先例：`server/modules/settings/agy-custom-endpoint.settings.ts` / `agy-custom-endpoint.store.ts`）：`~/.config/cloudpit/github-oauth.json`（clientId、publicOrigin，写入 0600，version 为内容哈希）和 `~/.config/cloudpit/github.secrets/client-secret.key`（0600，只写）。GET 只返回 `{ set, masked }`，任何响应、错误和日志都不得包含 secret 值。读取不缓存，每次 OAuth 操作重新读，保存即生效。环境变量保留为 fallback（三项整组取用，不跨来源混搭）；可选 `SHARED_INSTANCE_GITHUB_AUTHORIZE_URL` / `_TOKEN_URL` / `_API_BASE_URL` 仍只走 env，不放进 Web 表单，避免 Owner 把 client secret 发往任意地址的 SSRF/凭据外泄面。损坏的 JSON 文档不能让 Owner 被迫回终端：reading 返回 corrupt 警告和版本，允许一次带 `expectedVersion` 的保存覆盖修复。

首次绑定还有一个已实测的独立缺陷：session cookie 是 `SameSite=Strict`（`sessions.ts:110`，`shared-instance-login.test.ts:119` 钉死）。Chromium 153 探针证明：从本站页面出发、GitHub 直接 302 回来时 Strict cookie 会随回调发送；但用户首次授权时 GitHub 会先提交一个授权确认页，用户点击 Authorize 后的回调是跨站导航，Strict cookie 不会发送，bind 回调得到 `session_required`。GitHub 登录（login purpose）不受影响，因为它不需要旧 session。修复方式（已由用户确认）：保留全站 Strict，不动现有安全 pin，改为在 bind start 时签发一条**专用 Lax 证明 cookie**（`HttpOnly; SameSite=Lax; Path=/api/shared-instance/github/callback; Max-Age<=600; Secure` in production），内容为签名的 `{ userId, stateHash, exp }`；callback 在 session cookie 缺失时用这条 cookie 证明，校验 userId 与 attempt.user_id 一致、stateHash 与本次 state 一致，成功后清除。该 cookie 从不发给 GitHub；即使攻击者拿到 state，也拿不到 HttpOnly 的证明 cookie，不能把 GitHub 绑到别人账户。

非目标：GitHub Enterprise 自定义 URL 的 Web 编辑；多 OAuth provider；自动创建本地账户、按 GitHub username/email 合并、角色升级；改变用户名密码登录或现有 session/CSRF/角色/禁用/撤销语义。

## Plan

1. 新增 `github-oauth-config.store.ts` / `github-oauth-config.ts`：解析路径（支持测试用 env override），读取文档与 secret 文件，计算内容哈希版本，验证并归一化 `clientId` / `publicOrigin` / 可选 secret；实现 `read()`（含 source、configured、secret.set/masked、callbackUrl、environmentConfigured、warnings、corrupt）与 `write()`（`expectedVersion` 版本冲突 409；clientId 变化且未提供新 secret 时 400；空白 secret 保留旧值；原子写 0600；保留未知顶层键）。三项齐备的 settings 文档优先于 env；否则用完整 env；否则 `none`，不做字段混搭。损坏文档返回 corrupt 警告并允许覆盖修复。
2. 改 `github-auth.ts`：`createGithubOAuthService` 接受可注入的 config source 与 upstream factory，每次 `startLogin` / `startBind` / `callback` 重新读；保留现有静态 `config` + fake `upstream` 参数作为测试兼容路径。callback 的 bind 分支接受 `bindProof?: { userId, stateHash }`：session 存在时沿用现有 session 校验；session 缺失时用 proof 校验（userId === attempt.user_id 且 stateHash === 本次 state 哈希），否则维持 `session_required` / `session_mismatch`。
3. 改 `github-routes.ts`：新增 `GET /shared-instance/github/config`（authenticate + requireOwner）与 `PUT /shared-instance/github/config`（authenticate + requireCsrf + requireOwner），返回/接收上述 reading/write 形状，永不回显 secret；`GET /shared-instance/github/link` 增加 `configured: boolean`；`POST /shared-instance/github/bind/start` 在返回 authorize URL 的同一次响应里设置 bind proof cookie；callback 读取 session 与 proof cookie，调用 service 后清除 proof cookie（Max-Age=0）。所有错误只返回稳定 code，不包含路径或 secret。
4. 改 `shared-instance-rest-wiring.ts`：构建 config store 与 bind-proof signer（使用与 session 服务相同的 secret 来源），把 store、proof 和 `requireOwner` 注入 github router；把 config source 注入 github service。
5. 前端：在 `sharedInstanceGithub.ts` 增加 config 路径、reading/write 类型与 `fetchGithubConfig` / `saveGithubConfig`，`fetchGithubLink` 带 `configured`；新增 `useGithubOAuthConfig` hook 与 `GithubOAuthConfigSection`，在 `AccountSettingsTab` 的 Account tab 中仅对 Owner 渲染（用户已确认放在 Account tab）。Link 区块：未配置时不显示 Link，显示 Owner 去配置/非 Owner 联系 Owner 的说明；已配置但 `window.location.origin !== publicOrigin` 时禁用并提示改用 public origin；保存后用 revision 触发 Link 区块重新读取。配置表单展示 clientId、write-only clientSecret（占位说明留空保留）、publicOrigin（首次用 `window.location.origin` 预填）、callbackUrl + 复制、source/warnings/version、保存/清除；409 提示重新加载。Account tab 读取 `?github=error&reason=...` 与 `?github=connected` 映射成可读提示并清理 URL；登录页把 `reason=not_configured` 映射成明确文案。所有新文案补齐 12 个 locale 的 settings.json / auth.json。
6. 测试与文档：新增 store/service/route/bind-proof/UI 测试；扩展现有 GitHub auth、link UI、login UI 测试；给新 server 测试文件补 `scripts/suite-duration-baseline.tsv` 行；更新 `docs/operations/shared-instance.md`（Owner 配置步骤、callback URL、source 优先级、env fallback、503/`session_required` 排障）与 `.env.example` 注释块。

## AC

- [x] Store 测试（新 `server/modules/auth/tests/github-oauth-config-store.test.ts`，`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/github-oauth-config-store.test.ts` 退出 0）证明：无文档+无 env → `configured:false/source:none` 且不抛；完整 env → `source:environment` 且 callbackUrl 由 env origin 派生；完整文档+secret → `source:settings`、`secret.set:true`、masked 固定、序列化结果不含 secret 原文；半套文档+完整 env → 取完整 env，不与文档字段混搭；secret 文件 0644 → warning 点名期望 600；损坏 JSON → corrupt warning + 版本，带该版本 PUT 可覆盖修复；陈旧 expectedVersion → 409 `VERSION_CONFLICT` 且文件字节不变；clientId 变化但未给 secret → 400，给了 → 200 且 secret 文件更新；省略/空白 secret 保留旧值；文档写入后 mode 为 0600；未知顶层键保存后保留。
- [x] Service 即时生效测试（扩展 `server/modules/auth/tests/shared-instance-github-auth.test.ts`，同命令退出 0）证明：同一进程不重建 service，保存配置前 `startBind` 返回 null/未配置，保存后下一次 `startBind` / `startLogin` 返回的 URL 含保存的 client_id 与 redirect_uri；callback 由 fake upstream factory 记录到的配置使用保存的 secret；连续两次保存两种配置各自生效，无需重启。
- [x] 配置路由授权测试（同一 HTTP 测试）证明：匿名 GET/PUT → 401；Reader/Writer 带 session+CSRF GET/PUT → 403；Owner GET → 200 reading；Owner PUT → 200；PUT 缺 CSRF → 403 `SHARED_INSTANCE_CSRF_INVALID`；所有响应/错误/日志不含 secret 原文；`GET /link` 的 `configured` 与 store 状态一致。
- [x] Bind proof cookie 测试（新 `server/modules/auth/tests/shared-instance-github-bind-proof.test.ts`，`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-bind-proof.test.ts` 退出 0）证明：bind start 的 Set-Cookie 含 `HttpOnly`、`SameSite=Lax`、`Path=/api/shared-instance/github/callback`、`Max-Age<=600`；无 session、有效 proof → bind 成功且 mapping 写入；无 session、无 proof → `session_required` 且 mapping 行数不变；proof 被篡改/userId 不符/stateHash 不符 → 拒绝且 mapping 行数不变；仅 session（模拟 GitHub 直接 302）仍成功；callback 后 proof cookie 以 `Max-Age=0` 清除；login start/callback 不设置 proof cookie。
- [x] UI 测试（新 `src/modules/settings/tests/shared-instance-github-owner-config-ui.test.tsx` + 扩展 `shared-instance-github-link-ui.test.tsx`、`shared-instance-github-login-ui.test.tsx`，`npx vitest run <三个文件>` 退出 0）证明：Owner 在 Account 看到配置块、非 Owner 看不到；GET 渲染 source/version/masked secret 且 DOM 不含 secret 原文；保存发送带 `x-csrf-token` 与 `expectedVersion` 的 PUT，空白 secret 不发送；409 显示重新加载、403 显示 forbidden；`configured:false` 时 Link 不出现并显示说明，`configured:true` 且 origin 一致时 Link 出现，origin 不一致时禁用并提示；保存成功后 Link 区块重新拉取；`?github=error&reason=not_configured` 在登录页显示明确文案；locale 完整性测试通过。
- [x] 文档/安全审计：`docs/operations/shared-instance.md` 含 Owner 配置步骤、callback URL、settings>env>none 优先级、secret 只写、503 与首次授权后 `session_required` 排障；`.env.example` 含三项注释块并注明 Settings UI 是常规入口；`node scripts/shared-instance/security-audit.mjs --check` 退出 0；真实挂载路由清单测试（扩展 AC-7）包含新增的 config GET/PUT 并断言匿名 401、Reader/Writer 403、缺 CSRF 403。
- [x] 回归与仪器：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts server/modules/auth/tests/shared-instance-accounts.test.ts server/modules/auth/tests/shared-instance-route-coverage.test.ts server/modules/auth/tests/shared-instance-github-auth.test.ts` 退出 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` 退出 0（新 server 测试文件的 duration baseline 行已补）；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` 退出 0 并记录真实 L_G/L_D 读数；`npm run typecheck` 退出 0；`npm run lint` 退出 0；`bash scripts/test.sh --for-task gap-shared-instance-github-oauth-owner-config --allow-thin` 退出 0（由机械 fan-in 执行，worker 不自行跑全量 suite）；anti-drift Touches 检查退出 0。
- [ ] 真实 DoD：在运行中的实例上，Owner 只通过 Settings → Account 页面保存真实 GitHub OAuth App 的 clientId/clientSecret/publicOrigin（不编辑 env、不重启），从配置的 public origin 首次点击 Link GitHub，经过 GitHub 授权确认页后回到应用并显示 linked；unlink 后该 GitHub subject 登录 `not_linked`；Reader/Writer 直接 PUT 配置得到 403。证据包含截图、HTTP 状态、服务端日志（不含 secret）和 secret 文件 mode=600。当前环境缺少真实 GitHub OAuth App 的 clientId/clientSecret 与 Owner 对该 App 的 GitHub 授权，无法完成真实往返，保留未勾并记明缺失输入（待外部）

## Evidence

（执行记录，2026-12-20，worktree `/data/home/yale/work/claudecodeui-worktrees/gap-shared-instance-github-oauth-owner-config`；提交 `4fe769029`。）

- AC-1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/github-oauth-config-store.test.ts` → exit 0；tests 1 / pass 1 / fail 0；diagnostic `store source=settings secret.set=true masked=******** conflict=409 repair=ok modes=600`。覆盖无文档+无 env、完整 env、settings 优先、半套文档不混搭、0644 warning、corrupt 修复、陈旧版本 409 字节不变、clientId 变化 400/200、空白 secret 保留、0600、未知键保留。
- AC-2/AC-3（HTTP）`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-auth.test.ts` → exit 0；tests 8 / pass 8 / fail 0；diagnostic `routes mounted=17 anonymous=start/callback:302 protected:401 no-csrf=403 reader/writer-config=403 owner-config=200 source=settings secret=never-echoed`、`live-config starts=null->first-client->second-client saved-secret-used=first-secret->second-secret`。PUT 缺 CSRF 返回 403 `SHARED_INSTANCE_CSRF_INVALID`；GET/PUT 响应文本经断言不含 secret 原文。
- AC-4 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-github-bind-proof.test.ts` → exit 0；tests 3 / pass 3 / fail 0；diagnostic `bind proof http=302 github=connected mapping=+1 clear=Max-Age=0`、`no-proof/tampered/wrong-user/wrong-state=302 refused mappings=1->1`、`session-bind=connected mapping=+1 login-proof=none`。
- AC-5 `npx vitest run src/modules/settings/tests/shared-instance-github-owner-config-ui.test.tsx src/modules/settings/tests/shared-instance-github-link-ui.test.tsx src/modules/auth/tests/shared-instance-github-login-ui.test.tsx` → exit 0；3 files，tests 19 / pass 19 / fail 0（8 + 6 + 5）。
- AC-6 `node scripts/shared-instance/security-audit.mjs --check` → exit 0；`117 entries (bypass-filed=0, default-deny=14, enforced=89, middleware=4, own-auth=1, public=8, service=1) · static=8/8 · controls=26/26 · findings=1 fixed`。docs 与 `.env.example` 已更新；新 config GET/PUT 已并入 AC-7 的真实路由清单断言。
- AC-7 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts server/modules/auth/tests/shared-instance-accounts.test.ts server/modules/auth/tests/shared-instance-route-coverage.test.ts server/modules/auth/tests/shared-instance-github-auth.test.ts` → exit 0；tests 22 / pass 22 / fail 0。`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` → exit 0；tests 25 / pass 25 / fail 0（duration baseline 已由 `scripts/reseal-change-impact-pins.mjs` 补两行）。`architecture-ratchet` + `server-import-cycle-budget` → exit 0；tests 26 / pass 26 / fail 0。`npm run typecheck` → exit 0；`npm run lint` → exit 0（改动文件 0 warning）。anti-drift Touches → `ANTI-DRIFT OK ... 46 actual file(s), all within declared Touches`。全量 `scripts/test.sh --for-task ...` 由机械 fan-in 执行，worker 未自行跑。
- 新文件行数均 ≤260：`github-auth.ts` 237、`github-oauth-config.ts` 175、`github-oauth-config.store.ts` 216、`github-bind-proof.ts` 93、`github-routes.ts` 168、`shared-instance-rest-wiring.ts` 135、`GithubOAuthConfigSection.tsx` 161、`useGithubOAuthConfig.ts` 103、`AccountSettingsTab.tsx` 222。
- 真实 DoD 未执行：运行实例与工作区都没有可用的真实 GitHub OAuth App（缺 `clientId` / `clientSecret` 及 Owner 的 GitHub 授权），因此没有真实往返截图/HTTP 证据；该 AC 保持未勾并标注 `（待外部）`。

## DoD

真实落地必须发生在运行中的 Cloudpit Shared Instance 上：Owner 从浏览器 Account 页面完成 OAuth 配置保存，服务端在同一进程内下一次 `startBind` 立即使用新配置；首次 GitHub 授权（包含 GitHub 自己的授权确认页）能够完成 bind 并写入真实 SQLite mapping；unlink 后该 subject 无法再登录；非 Owner 直接请求被 403。不得只用单元测试、fixtures 或手工调用纯函数冒充落地，也不得用合并/构建成功代替上述读数。

配置的唯一必需操作面是 Web 页面；环境变量只作为部署 fallback 保留，并在文档中说明。secret 在保存、读取、错误、日志、审计中均不回显；存储文件为 0600；损坏文档可由 Web 保存修复。全站 session cookie 保持 `SameSite=Strict`，首次绑定由专用 Lax proof cookie 完成，现有 CSRF/角色/禁用/撤销/密码登录行为全部回归通过。

若真实 GitHub OAuth App 或可用的 owner 授权无法取得，本任务的 DoD 未满足：代码可以合并，但任务必须停在未完成状态并明确记为 `待外部`，不得以“配置能力已实现”代替真实往返。

## Touches

- `server/modules/auth/shared-instance/github-oauth-config.ts` (new)
- `server/modules/auth/shared-instance/github-oauth-config.store.ts` (new)
- `server/modules/auth/shared-instance/github-bind-proof.ts` (new)
- `server/modules/auth/shared-instance/github-auth.ts`
- `server/modules/auth/shared-instance/github-routes.ts`
- `server/modules/auth/shared-instance-rest-wiring.ts`
- `server/modules/auth/tests/github-oauth-config-store.test.ts` (new)
- `server/modules/auth/tests/shared-instance-github-bind-proof.test.ts` (new)
- `server/modules/auth/tests/shared-instance-github-auth.test.ts`
- `src/modules/auth/shared-instance/sharedInstanceGithub.ts`
- `src/modules/auth/index.ts`
- `src/modules/auth/LoginForm.tsx`
- `src/modules/auth/tests/shared-instance-github-login-ui.test.tsx`
- `src/modules/settings/hooks/useGithubOAuthConfig.ts` (new)
- `src/modules/settings/tabs/GithubOAuthConfigSection.tsx` (new)
- `src/modules/settings/tabs/AccountSettingsTab.tsx`
- `src/modules/settings/tabs/AccountGithubLinkSection.tsx`
- `src/modules/settings/tests/shared-instance-github-owner-config-ui.test.tsx` (new)
- `src/modules/settings/tests/shared-instance-github-link-ui.test.tsx`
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
- `docs/operations/shared-instance.md`
- `.env.example`
- `scripts/suite-duration-baseline.tsv`
- `tasks/gap-shared-instance-github-oauth-owner-config.md`

## ADR-007 暗轴记录

- L_G server-import-cycle-budget: files=1020 sccs=0（实测：`server/shared/tests/server-import-cycle-budget.test.ts` exit 0，目录级 SCC 为空；整树 file-level SCCs 仍是既有基线 [6,3]，本任务未新增）
