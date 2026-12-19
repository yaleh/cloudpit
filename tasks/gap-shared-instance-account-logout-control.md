---
id: gap-shared-instance-account-logout-control
title: Shared Instance Account 页面提供可见登出控制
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

在 Settings → Account 的已登录账号区域增加一个明确可见、可键盘操作的“Logout/登出”按钮，复用现有 `useAuth().logout()` facade，而不是在页面中重新实现 Cookie、CSRF 或本地状态清理。当前后端 `POST /api/shared-instance/logout`、`useSharedInstanceSession.logout()` 和 `AuthContext.logout()` 已存在，但生产 UI 没有任何调用方，导致用户只能通过开发者控制台手动发请求。<!-- dedup-ref --> 相关的 PW-03 Account 设置面已落地；本任务只补缺失的登出入口和真实操作验收。

## AC

- [x] `src/modules/settings/tabs/AccountSettingsTab.tsx` 渲染一个稳定的登出按钮（含 `data-testid="account-logout"`、可访问名称和现有 auth/logout 文案），并通过 `useAuth().logout()` 触发登出；`rg -n "account-logout|logout" src/modules/settings/tabs/AccountSettingsTab.tsx` 退出 0。
- [x] `src/modules/settings/tests/accountSettingsTab.test.tsx` 覆盖按钮可见性与点击行为，断言点击恰好调用 `logout` 一次，同时既有改密用例继续通过；`npx vitest run src/modules/settings/tests/accountSettingsTab.test.tsx` 退出 0。
- [x] 前端类型检查通过；`npm run typecheck` 退出 0，且不引入新的 TypeScript 错误。
- [x] 生产客户端构建通过并包含该控制；`npm run build:client` 退出 0，构建后的 `dist/` 由当前源码生成且不是旧 bundle。
- [x] 在启用 `SHARED_INSTANCE=1` 的真实 Cloudpit 浏览器会话中打开 Settings → Account，点击登出后 `GET /api/shared-instance/session` 返回 401 `SHARED_INSTANCE_UNAUTHENTICATED`，页面回到登录状态；使用真实浏览器工具记录 URL、响应状态和构建 SHA（不是只断言按钮存在）。

## DoD

Settings → Account 中的登出按钮已通过 shipped `AuthContext.logout()` 实际调用 server logout，当前浏览器 Cookie/会话被清除并回到登录界面；单用户 JWT 模式和 shared-instance Cookie/CSRF 模式均保持既有登出语义。单测、typecheck、client build 和真实启用服务的浏览器操作证据已记录在任务正文，且未用开发者控制台或仅隐藏控件替代真实 UI 验收。

该轴仍暗,理由:本任务只新增 Settings UI 控件与单测+e2e，未改变模块依赖/包结构，也未运行 ArchGuard 轴测量

## Verification

- AC1: `rg -n "account-logout|logout" src/modules/settings/tabs/AccountSettingsTab.tsx` → exit 0。命中 `data-testid="account-logout"`(120)、`onClick={() => logout()}`(121)、`t('auth:logout.button')`(125)；label 来自既有 auth namespace 的 `logout.button`，真实浏览器渲染为 “Sign Out”。
- AC2: `npx vitest run src/modules/settings/tests/accountSettingsTab.test.tsx` → exit 0，`1 file / 11 tests passed`。新增用例断言按钮可见、点击恰好调用 `logout` 一次且不触碰改密路径；既有改密/内联错误用例全部继续通过。
- AC3: `npm run typecheck` → exit 0（client + server + scripts 三个 tsc 项目均无输出、无新错误）。
- AC4: `npm run build:client` → exit 0；`dist/build-info.json` 的 `gitSha=3053ca4a72c47b0755d6f1e3d78b0f6e37610026`（当前 HEAD），`builtAt=2026-12-19T14:30:18.058Z`；`grep -l account-logout dist/assets/*.js` → `dist/assets/index-D1SNfMf6.js`，即新 bundle 含该控制而非旧产物。
- AC5: 真实 Chromium（Playwright）+ shipped server (`SHARED_INSTANCE=1`, 独立 SQLite) + shipped login form：`npx playwright test e2e/shared-instance-account-logout.spec.ts` → `1 passed (17.5s)`。证据行：
  `__ACCOUNT_LOGOUT_EVIDENCE__{"mode":"shared-instance","runner":"playwright chromium, 1 real browser context","buildSha":"3053ca4a72c47b0755d6f1e3d78b0f6e37610026","serverUrl":"http://127.0.0.1:20877","clientUrl":"http://127.0.0.1:6037","accountLogout":{"control":"Settings → Account [data-testid=\"account-logout\"]","controlText":"Sign Out","pageUrl":"http://127.0.0.1:6037/","beforeStatus":200,"logoutStatus":200,"afterStatus":401,"afterCode":"SHARED_INSTANCE_UNAUTHENTICATED","loginFormVisible":true}}`
  读数：登录后 session probe 200 → 点击可见 “Sign Out” 控制 → `POST /api/shared-instance/logout` 200 → `GET /api/shared-instance/session` 401 `SHARED_INSTANCE_UNAUTHENTICATED` → shared-instance 登录表单重新可见。
- 说明：验收放在聚焦 spec `e2e/shared-instance-account-logout.spec.ts`（已声明 Touches，可重复廉价运行）；既有 `e2e/shared-instance-multi-browser.spec.ts` 未改动。`AuthContext.tsx` / `sharedInstanceSession.ts` 未改，单用户 JWT 与 shared-instance 两种登出语义沿用 shipped facade。

## Touches

- src/modules/settings/tabs/AccountSettingsTab.tsx
- src/modules/settings/tests/accountSettingsTab.test.tsx
- e2e/shared-instance-account-logout.spec.ts
- e2e/shared-instance-multi-browser.spec.ts
- tasks/gap-shared-instance-account-logout-control.md
