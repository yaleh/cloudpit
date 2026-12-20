---
id: gap-shared-instance-session-bootstrap-on-live-cookie
title: Shared-instance 有效 cookie 会话在标签页丢失 sessionStorage 后仍可恢复（GET /session 补发 CSRF）
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
---
## Proposal

shared 模式的浏览器会话是 7 天无状态的 HMAC 签名 cookie（`server/modules/auth/shared-instance/sessions.ts:28`），解析只校验签名、`exp`、账号 `status` 与 `session_version`，服务端没有任何按空闲时间踢人的计时器；能提前失效的只有登出、改密、Owner 禁用/改角色。但客户端把公开身份和该 cookie 的 CSRF token 只放在 per-tab `sessionStorage`（`src/modules/auth/shared-instance/sharedInstanceSession.ts:154-179`）。手机浏览器在内存压力下丢弃后台标签页、用户打开第二个标签页、或标签页被系统重载时，`sessionStorage` 为空而 `cp_shared_session` cookie 仍有效：`GET /api/shared-instance/session` 返回 200，但挂载逻辑要求 identity 与 CSRF 两个本地副本同时存在才 `adopt`，否则 `src/modules/auth/ProtectedRoute.tsx:54` 渲染登录表单。CSRF 只在登录/改密/握手响应里下发，服务端没有“持有效 cookie 时补发”的路径，所以唯一出路是重新输入密码。

已实测：同一浏览器第一个标签页保持登录时，打开第二个标签页访问同域名仍被要求登录——cookie 有效、`sessionStorage` 不共享。本任务把“有效 cookie 会话”作为恢复依据：`GET /api/shared-instance/session` 在 cookie 认证通过后连同 `principal` 返回公开账户、角色和该会话的 CSRF token（`Cache-Control: no-store`）；客户端挂载时优先用服务端答案 adopt，`sessionStorage` 降级为滚动升级的回退与写穿缓存。安全上不放宽约束：cookie 仍 HttpOnly + SameSite=Strict，跨站请求带不上 cookie，跨域脚本因同源策略读不到响应体；CSRF token 不是会话凭据，XSS 本来就能用同源 cookie 直接发请求。bearer（CLI/MCP）认证不返回 CSRF token。

实现位置有一项硬约束：`server/modules/auth/auth.routes.ts` 当前 254 行、`src/modules/auth/shared-instance/sharedInstanceSession.ts` 当前 256 行，均未进入 architecture-ratchet 的 grandfathered census，任何一方超过 260 行都会红 lineBudget。因此服务端把响应组装放进新叶子 `server/modules/auth/shared-instance/session-bootstrap.ts`（route 只多一行 import 和一行 `Cache-Control`），客户端把 payload→identity/csrf 的解析放进 `sharedSessionProbe.ts`（80 行，空间充足），hook 的挂载块保持不增长（删掉旧的“另一标签页必须重登”注释即可抵扣）。

<!-- dedup-ref --> `gap-shared-instance-ws-session-revalidation-and-reconnect` 只处理 401 恢复与 WS 重连；`gap-shared-instance-account-logout-control` 只加登出入口。本任务只补“cookie 有效但 per-tab 副本丢失”的 bootstrap 与挂载恢复。

## AC

- [x] 服务端契约：`GET /api/shared-instance/session` 在 cookie 会话有效时返回 `{ success: true, principal, user, role, csrfToken }`；`csrfToken` 与登录响应下发的完全相同，`user.username` 是当前账户；响应带 `Cache-Control: no-store`；无 cookie 仍是 401 `SHARED_INSTANCE_UNAUTHENTICATED`；bearer 认证（`authMethod !== 'session'`）的响应不含 `csrfToken`。`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts` 退出 0。
- [x] 客户端挂载：`GET /api/shared-instance/session` 返回 200 且带 `user`/`role`/`csrfToken` 时，即使 `sessionStorage` 为空也立即 adopt（user、role、CSRF 进入内存并写穿 sessionStorage），不渲染登录表单；401 不 adopt；200 但缺 `csrfToken`（旧服务端）回退到既有 sessionStorage 副本，滚动升级不破。`npx vitest run src/modules/auth/tests/sharedInstanceSessionBootstrap.test.tsx` 退出 0。
- [x] 真实浏览器：同一 browser context 的页面 A 登录后，页面 B（新标签页，sessionStorage 为空）打开站点直接进入已认证 UI 且 `GET /api/shared-instance/session` 为 200；页面 A 执行 `sessionStorage.clear()` 后 reload 仍保持登录。`npx playwright test e2e/shared-instance-session-restore.spec.ts` 退出 0，并输出含 build SHA、两个页面的 session 状态、是否渲染登录表单的证据行。
- [x] 补发的 token 真的可用：页面 B 用该 CSRF token 发一次受保护的写请求——以 Owner 会话对 `POST /api/shared-instance/accounts` 发空 body，必须到达处理器返回 400 参数错误，而不是 403 `SHARED_INSTANCE_CSRF_INVALID`；同一次 e2e 记录 403 负控（无 token）与 400 正控（补发 token）两个状态码。
- [x] 行数棘轮：`server/modules/auth/auth.routes.ts` 与 `src/modules/auth/shared-instance/sharedInstanceSession.ts` 均不超过 260 行（`test $(wc -l < <file>) -le 260`），`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` 退出 0。
- [x] `npm run typecheck` 与 `npm run build:client` 退出 0；`dist/build-info.json` 的 `gitSha` 等于当前 HEAD，且构建产物包含本次客户端改动。
- [x] `docs/security/shared-instance.md` 写明 cookie 有效时 `GET /session` 补发 CSRF 的契约与安全论证（HttpOnly + SameSite=Strict + 同源策略；bearer 不返回），并删除“另一个标签页必须重新登录”的旧表述；`rg -n "csrfToken" docs/security/shared-instance.md` 退出 0。既有 `npx vitest run src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx src/modules/auth/tests/shared-instance-github-login-ui.test.tsx` 退出 0。

## DoD

在 `SHARED_INSTANCE=1` 的真实服务 + 真实 Chromium 上操作 shipped UI：页面 A 登录后，同一 context 的页面 B（sessionStorage 为空）打开站点即进入已认证 UI，`GET /api/shared-instance/session` 返回 200 并下发 CSRF，页面 B 用补发的 token 发一次受 CSRF 保护的写请求被处理器接受（无 token 为 403，补发后为 400 参数错误而非 403）；页面 A 清空 sessionStorage 后 reload 仍保持登录；登出或服务端 401 后仍回到登录页。Verification 记录 build SHA、两个页面的 URL、session 状态码、CSRF 写请求的正负状态码与是否渲染登录表单。只改服务端字段、只跑单测、或只让 session 请求 200 而不实际使用补发的 token，都不算完成。

## Evidence

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-login.test.ts` — 9/9 pass, incl. the new "GET /session bootstraps a live cookie with THIS session CSRF token" (csrfToken === login answer, user.username=owner, Cache-Control: no-store, missing cookie 401 SHARED_INSTANCE_UNAUTHENTICATED) and the bearer case (identity present, `csrfToken` absent).
- AC2: `npx vitest run src/modules/auth/tests/sharedInstanceSessionBootstrap.test.tsx` — 5/5 pass (empty sessionStorage adopts from a 200 bootstrap; 401 does not adopt; an older server without `csrfToken` falls back to this tab's stored copies).
- AC3+AC4+DoD: `npx playwright test e2e/shared-instance-session-restore.spec.ts` — `1 passed (21.2s)` on build `562f5b391`. Readings: pageB session=200, csrfTokenPresent=true, loginFormVisible=false; CSRF write without token=403 `SHARED_INSTANCE_CSRF_INVALID`, with the re-issued token=400 `SHARED_INSTANCE_CREDENTIALS_REQUIRED`; pageA after sessionStorage.clear()+reload session=200 loginFormVisible=false; logout=200 then session=401 loginFormVisible=true.
- AC5: `auth.routes.ts`=260 lines, `sharedInstanceSession.ts`=251 lines (both <=260); `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` — 10/10 pass (lineBudget total=312780=pinned, newFileLimit=260).
- AC6: `npm run typecheck` rc=0; `npm run build:client` rc=0; `dist/build-info.json` gitSha=`562f5b391f01acf99df8a1b536b9734bc56229b9` == HEAD; the build ran at HEAD, which contains the client change in `sharedSessionProbe.ts` + `sharedInstanceSession.ts`.
- AC7: `rg -n "csrfToken" docs/security/shared-instance.md` rc=0 (contract paragraph under "Browser sessions, CSRF and tokens"; the old "another tab must sign in again" behavior is retired); `npx vitest run src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx src/modules/auth/tests/shared-instance-github-login-ui.test.tsx` — 10/10 pass.
- Implementation commit: `562f5b391f01acf99df8a1b536b9734bc56229b9`.

该轴仍暗,理由:本任务给一个已存在的会话端点补发字段并调整客户端挂载，未改模块边界、依赖关系或包结构，架构轴无新增读数

## Touches

- tasks/gap-shared-instance-session-bootstrap-on-live-cookie.md
- server/modules/auth/auth.routes.ts
- server/modules/auth/shared-instance/session-bootstrap.ts (new)
- server/modules/auth/tests/shared-instance-login.test.ts
- src/modules/auth/shared-instance/sharedSessionProbe.ts
- src/modules/auth/shared-instance/sharedInstanceSession.ts
- src/modules/auth/tests/sharedInstanceSessionBootstrap.test.tsx (new)
- src/modules/auth/tests/sharedInstanceSessionRecovery.test.tsx
- e2e/shared-instance-session-restore.spec.ts (new)
- docs/security/shared-instance.md