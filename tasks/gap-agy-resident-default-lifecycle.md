---
id: gap-agy-resident-default-lifecycle
title: agy 新会话默认生命周期从 per-run 改为 resident
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal
agy 的 resident ACP 路径已经由 M2 在 fake 与真实 agy 1.5.25 两条臂上实测：同一进程两轮、cancel 后同 pid 存活、close 后无残留。但 capability 行仍把 defaultLifecycleMode 写成 per-run，因此每个新建 agy 会话默认走 headless per-run，与用户裁定的 resident 优先不一致。本任务只改默认声明与对应断言，不改 resident 实现，也不改 per-run 兜底。

## Plan
1. 把 provider-capabilities.service.ts 的 agy 行 defaultLifecycleMode 从 per-run 改为 resident，并更新解释注释；lifecycleModes 保持 ['per-run','resident']。
2. 更新 agy-resident-acp.test.ts 的 (e) 断言：默认 resident，per-run 仍可通过显式选择使用。
3. 新增 agy-resident-default-lifecycle.test.ts：读 capability 行与 resolveDefaultLifecycleMode('agy')，并断言其他 provider 的默认值不变。
4. 在 newSessionLifecycleController.test.ts 增加 agy 用例：capability 默认 resident 时快照显示 resident，toggle 后 per-run，spend 后回到 resident。
5. 复跑 agy resident 与 per-run 测试、typecheck 与 session-creation 相关断言。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-default-lifecycle.test.ts` exit 0：agy 默认 resident，lifecycleModes 含 per-run 与 resident，其他 provider 默认值不变。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0，(e) 断言已改为 resident 默认。
- [ ] `npx vitest run src/modules/chat/tests/newSessionLifecycleController.test.ts` exit 0，agy 用例显示 resident 默认且可切换 per-run。
- [ ] `npm run typecheck` exit 0。
- [ ] 现有 `agy-perrun-frontend.test.ts`、`agy-permission-bridge.test.ts`、`session-creation-selection.test.ts` 仍绿，per-run 兜底未被破坏。

## DoD
在真实应用里新建一个 agy 会话，session 行的 lifecycle_mode 为 resident，首轮走同一 `agy acp` 进程；把该会话显式切到 per-run 时仍能创建 per-run 会话；Claude/Codex 的 resident 默认与 Cursor/OpenCode 的 per-run 默认不变。只改 capability 常量或只跑单文件不算完成。

## Touches
- tasks/gap-agy-resident-default-lifecycle.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-resident-default-lifecycle.test.ts (new)
- src/modules/chat/tests/newSessionLifecycleController.test.ts