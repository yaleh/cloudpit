---
id: gap-agy-capability-and-login-fixes
title: agy capability 与登录命令对齐：三个权限模式、支持权限请求、agy acp --login
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-resident-default-lifecycle
---
## Proposal
M3 已实测 resident ACP 的 session/request_permission 与真实浏览器 Allow/Deny，但 capability 行仍是 permissionModes ['default']、supportsPermissionRequests false，且登录命令写成 agy install（只配置 PATH，不登录）。这三处声明与实现不一致，本任务把声明对齐，不改权限桥实现。

## Plan
1. permissionModes 改为 ['default','acceptEdits','plan']，defaultPermissionMode 保持 default；agyModeId 已有对应映射。
2. supportsPermissionRequests 改为 true。设计理由：resident ACP 有权限桥；per-run headless 不发权限请求，且其 permissions facet 复用同一个共享审批账本，因此 true 不会制造一个无法 settle 的 pending。测试同时覆盖 resident allow/deny 与 per-run 无请求不挂起。
3. loginCommand 改为 agy acp --login，并更新 descriptor 测试与前端断言。
4. 新增 server 测试 agy-capability-and-login.test.ts 与前端测试 agyProviderDescriptor.test.ts。
5. 复跑权限桥、per-run、descriptor 与 typecheck。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-capability-and-login.test.ts` exit 0：permissionModes 精确为 default/acceptEdits/plan，supportsPermissionRequests=true，loginCommand 为 agy acp --login。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-bridge.test.ts` exit 0：resident allow/deny 与无人值守拒绝不变；per-run headless 无权限请求且 turn 正常结束。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-perrun-frontend.test.ts` exit 0：descriptor 断言已更新为 agy acp --login。
- [ ] `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts` exit 0：descriptor 的 loginCommand 与 provider 表对齐。
- [ ] `npm run typecheck` exit 0。

## DoD
在真实应用里 agy composer 出现 Default、Accept edits、Plan 三个权限模式；resident 会话的 shell 权限请求仍显示 Allow/Deny 并真实执行或拒绝；per-run headless 仍把软拒绝报为失败而不是挂起；点击登录执行 agy acp --login。只改常量或只跑单文件不算完成。

## Touches
- tasks/gap-agy-capability-and-login-fixes.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/agy-capability-and-login.test.ts (new)
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/agy-perrun-frontend.test.ts
- src/shared/constants.ts
- src/shared/tests/agyProviderDescriptor.test.ts (new)