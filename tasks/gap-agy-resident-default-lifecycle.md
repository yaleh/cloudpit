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
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-default-lifecycle.test.ts` exit 0：agy 默认 resident，lifecycleModes 含 per-run 与 resident，其他 provider 默认值不变。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0，(e) 断言已改为 resident 默认。
- [x] `npx vitest run src/modules/chat/tests/newSessionLifecycleController.test.ts` exit 0，agy 用例显示 resident 默认且可切换 per-run。
- [x] `npm run typecheck` exit 0。
- [x] 现有 `agy-perrun-frontend.test.ts`、`agy-permission-bridge.test.ts`、`session-creation-selection.test.ts` 仍绿，per-run 兜底未被破坏。

## DoD
在真实应用里新建一个 agy 会话，session 行的 lifecycle_mode 为 resident，首轮走同一 `agy acp` 进程；把该会话显式切到 per-run 时仍能创建 per-run 会话；Claude/Codex 的 resident 默认与 Cursor/OpenCode 的 per-run 默认不变。只改 capability 常量或只跑单文件不算完成。

## Touches
- tasks/gap-agy-resident-default-lifecycle.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-resident-default-lifecycle.test.ts (new)
- server/modules/providers/tests/agy-read-facets.test.ts
- src/modules/chat/tests/newSessionLifecycleController.test.ts
- e2e/agy-provider-select.spec.ts

## Evidence
AC readings, all run in the task worktree against commit 570970fca:

- AC1 `agy-resident-default-lifecycle.test.ts`: pass 2 / fail 0, exit 0. Readings: agy `defaultLifecycleMode='resident'`, `lifecycleModes=['per-run','resident']`, `resolveDefaultLifecycleMode('agy')='resident'`; claude=resident, codex=resident, cursor=per-run, opencode=per-run; unknown provider falls back to per-run.
- AC2 `agy-resident-acp.test.ts`: pass 5 / fail 0, exit 0. (e) now asserts `defaultLifecycleMode='resident'`; the two-turn one-pid, cancel-keeps-pid and close-leaves-no-group arms still pass. Log line: `lifecycleModes=per-run,resident default=resident`.
- AC3 `newSessionLifecycleController.test.ts` (vitest): 7 tests passed, exit 0. New agy case: snapshot `{provider:'agy', mode:'resident', canToggle:true}` → toggle → `per-run` create override → spend → back to `resident`.
- AC4 `npm run typecheck`: exit 0 (root + server + scripts tsc projects).
- AC5 siblings: `agy-perrun-frontend.test.ts` + `agy-permission-bridge.test.ts` + `agy-read-facets.test.ts` together pass 29 / fail 0; `session-creation-selection.test.ts` pass 9 / fail 0. `agy-read-facets.test.ts` was updated from `resolveDefaultLifecycleMode('agy')='per-run'` to `'resident'` (sibling pin, declared in Touches).

Real-app (DoD) evidence, run against the shipped app and the checked-in fake CLI in isolated data dirs:

- `node_modules/.bin/playwright test e2e/agy-permission.spec.ts` → 3 passed. The new-session switch is already ON (default resident) and the resident ACP path serves the turns; session row read from the isolated `auth.db`: session `b6a43c62-35f5-4a03-8aab-5b76a48eaba2`, provider `agy`, `lifecycle_mode='resident'`.
- `node_modules/.bin/playwright test e2e/agy-provider-select.spec.ts` → 1 passed. With the default now resident, the criterion explicitly turns the switch OFF (`armPerRunSwitch`) before sending; the headless `agy --print` branch is invoked (`headless.conversationId=06d9b7ec-bac6-4d0f-8ab7-c784e445f6ed`) and session `5dd50fb3-8c2a-4636-9b63-3fec8bc8563c` is stored with `lifecycle_mode='per-run'`. This is the explicit per-run fallback, still working.
- Claude/Codex resident and Cursor/OpenCode per-run defaults are pinned unchanged by AC1's second case.

该轴仍暗,理由: 本任务只翻 capability 行默认声明与对应断言，未改模块结构或导入边，无结构轴可采读数。
