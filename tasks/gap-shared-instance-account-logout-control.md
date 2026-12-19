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

- [ ] `src/modules/settings/tabs/AccountSettingsTab.tsx` 渲染一个稳定的登出按钮（含 `data-testid="account-logout"`、可访问名称和现有 auth/logout 文案），并通过 `useAuth().logout()` 触发登出；`rg -n "account-logout|logout" src/modules/settings/tabs/AccountSettingsTab.tsx` 退出 0。
- [ ] `src/modules/settings/tests/accountSettingsTab.test.tsx` 覆盖按钮可见性与点击行为，断言点击恰好调用 `logout` 一次，同时既有改密用例继续通过；`npx vitest run src/modules/settings/tests/accountSettingsTab.test.tsx` 退出 0。
- [ ] 前端类型检查通过；`npm run typecheck` 退出 0，且不引入新的 TypeScript 错误。
- [ ] 生产客户端构建通过并包含该控制；`npm run build:client` 退出 0，构建后的 `dist/` 由当前源码生成且不是旧 bundle。
- [ ] 在启用 `SHARED_INSTANCE=1` 的真实 Cloudpit 浏览器会话中打开 Settings → Account，点击登出后 `GET /api/shared-instance/session` 返回 401 `SHARED_INSTANCE_UNAUTHENTICATED`，页面回到登录状态；使用真实浏览器工具记录 URL、响应状态和构建 SHA（不是只断言按钮存在）。

## DoD

Settings → Account 中的登出按钮已通过 shipped `AuthContext.logout()` 实际调用 server logout，当前浏览器 Cookie/会话被清除并回到登录界面；单用户 JWT 模式和 shared-instance Cookie/CSRF 模式均保持既有登出语义。单测、typecheck、client build 和真实启用服务的浏览器操作证据已记录在任务正文，且未用开发者控制台或仅隐藏控件替代真实 UI 验收。

## Touches

- src/modules/settings/tabs/AccountSettingsTab.tsx
- src/modules/settings/tests/accountSettingsTab.test.tsx
- e2e/shared-instance-multi-browser.spec.ts
- tasks/gap-shared-instance-account-logout-control.md