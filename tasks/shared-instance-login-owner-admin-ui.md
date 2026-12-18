---
id: shared-instance-login-owner-admin-ui
title: MU-07 Shared Instance 登录页与 Owner 用户管理 UI：本地账号登录、创建/改角色/禁用/重置/吊销，12 语言完整
status: todo
labels:
  - shared-instance
  - ui
parent: null
children: []
extra:
  milestone: MU-07
depends_on:
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-532
---
## Proposal

现有前端认证只有单用户形状：`src/modules/auth/LoginForm.tsx`、`SetupForm.tsx`、`AuthContext.tsx` 与 `ProtectedRoute.tsx` 假定“首个用户注册后即唯一用户”，没有角色、没有 Owner 账号管理页，也没有 shared-instance 的登录入口。Shared Instance 需要 Owner 能创建/禁用/改角色/重置密码/吊销会话，其他角色能用自己的本地账号登录；同时 UI 不能成为权限边界——Reader 的写拒绝仍由服务端 Gate 决定。

本任务只做前端登录与 Owner 用户管理，不改认证后端（MU-03 已提供），不改 REST/WS 授权（MU-04/05），不改单用户默认界面。

## Plan

1. 登录页：shared-instance 模式下显示用户名/密码与错误提示，不显示“首次注册/Setup”入口；单用户模式保持现有 setup/login 流程不变。
2. `AuthContext` 暴露当前 Principal 的 `role` 与 `username`（只读展示用）；不把角色当权限判断，只用于隐藏/禁用明显无效的控件。
3. 新增 Owner 用户管理 Tab（`src/modules/settings/tabs/SharedInstanceUsersSettingsTab.tsx` + `sharedInstanceUsersApi.ts`）：列表、创建用户、设置角色（reader/writer/owner）、禁用/启用、重置密码、吊销会话；所有写操作带 CSRF token；错误与空状态可读。
4. 路由/导航：仅 Owner 能看到用户管理 Tab；Reader/Writer 访问时由服务端返回 403，前端显示无权限而不是崩溃。
5. i18n：新增文案在 12 个 locale 的 `auth.json` 与 `settings.json` 中齐全，不显示原始 key。
6. 测试：RTL/vitest 覆盖 shared 登录成功/失败、单用户 setup 不回归、Owner 用户管理 CRUD 调用、CSRF 透传、非 Owner 不显示管理 Tab、12 locale 键完整。

## AC

- [ ] AC1：`npx vitest run src/modules/auth src/modules/settings/tests/sharedInstanceUsersSettingsTab.test.tsx` 退出 0；覆盖 shared 登录成功/失败、单用户 setup 流程不变、Owner 管理页创建/改角色/禁用/重置密码/吊销会话的请求与 UI 反馈。
- [ ] AC2：shared 模式下登录页不出现开放注册/Setup 入口；单用户模式原有 setup/login 行为与文案不变。
- [ ] AC3：非 Owner 用户看不到用户管理 Tab；直接请求服务端管理接口时由服务端 403 拒绝，前端只显示无权限；UI 隐藏不是安全证据。
- [ ] AC4：所有状态变更请求携带 CSRF token；缺失时 UI 显示可读错误，测试断言不会出现“看似成功但服务端拒绝”的静默失败。
- [ ] AC5：12 个 locale 的 `auth.json` 与 `settings.json` 新键齐全；i18n 检查退出 0；不出现原始 key 或硬编码英文。
- [ ] AC6：`npx tsc --noEmit -p tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：登录与 Owner 管理页由组件测试实际渲染并驱动 API；不是只新增未挂载的组件。
- Owner 能完成账号生命周期操作；Reader/Writer 不能看到或调用管理面；服务端仍是最终拒绝者。
- 单用户默认 UI 无回归；12 语言完整。

## Touches

- tasks/shared-instance-login-owner-admin-ui.md
- src/modules/auth/LoginForm.tsx
- src/modules/auth/SetupForm.tsx
- src/modules/auth/AuthScreenLayout.tsx
- src/modules/auth/context/AuthContext.tsx
- src/modules/auth/index.ts
- src/modules/settings/SettingsSidebar.tsx
- src/modules/settings/tabs/SharedInstanceUsersSettingsTab.tsx (new)
- src/modules/settings/tabs/sharedInstanceUsersApi.ts (new)
- src/modules/settings/tests/sharedInstanceUsersSettingsTab.test.tsx (new)
- src/modules/i18n/locales/de/auth.json
- src/modules/i18n/locales/de/settings.json
- src/modules/i18n/locales/en/auth.json
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/es/auth.json
- src/modules/i18n/locales/es/settings.json
- src/modules/i18n/locales/fr/auth.json
- src/modules/i18n/locales/fr/settings.json
- src/modules/i18n/locales/id/auth.json
- src/modules/i18n/locales/id/settings.json
- src/modules/i18n/locales/it/auth.json
- src/modules/i18n/locales/it/settings.json
- src/modules/i18n/locales/ja/auth.json
- src/modules/i18n/locales/ja/settings.json
- src/modules/i18n/locales/ko/auth.json
- src/modules/i18n/locales/ko/settings.json
- src/modules/i18n/locales/ru/auth.json
- src/modules/i18n/locales/ru/settings.json
- src/modules/i18n/locales/tr/auth.json
- src/modules/i18n/locales/tr/settings.json
- src/modules/i18n/locales/zh-CN/auth.json
- src/modules/i18n/locales/zh-CN/settings.json
- src/modules/i18n/locales/zh-TW/auth.json
- src/modules/i18n/locales/zh-TW/settings.json
