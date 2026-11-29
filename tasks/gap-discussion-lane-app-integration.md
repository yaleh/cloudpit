---
id: gap-discussion-lane-app-integration
title: 讨论 lane 应用内集成：真实路由 + WorkspaceMain 挂载 + assistant 尾部入口 + 侧栏讨论集合
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-discussion-lane-read-only-anchor
  - gap-discussion-lane-records-lifecycle
  - gap-discussion-lane-ui-switch-preview
  - gap-discussion-lane-sidebar-containment
goal_ac: AC-480
---
## Proposal

四个功能分片（AC-474/475/476/477）各自只交付新模块与单测，没有 HTTP 路由，也没有挂到真实应用树；人工验收会在隔离实例上看不到任何讨论入口，必然失败。本任务在它们之上做端到端接线：讨论服务暴露真实 Express 路由；`WorkspaceMain` 挂载讨论宿主；assistant 尾部出现“开始讨论”入口；侧栏出现默认折叠的讨论集合与打开/收回操作。只接线，不重写分片语义。

### 已知约束（必须处理，否则本任务会红）

- `server/index.ts` 已在 oversize ratchet 基线（2980 行）：新增路由挂载必须等量删除或按仓库既有 RECORDED CHANGE 机制登记，最终行数不得超过基线。
- `ChatInterface.tsx` 也在基线（1477 行）且本任务不应改它：入口通过 `DiscussionLaneContext` 从 `WorkspaceMain` 提供，`MessageComponent` 直接消费，避免 prop 穿过 `ChatMessagesPane`（799 行，仅 1 行余量）。
- `SidebarContent.tsx` 744 行、`MessageComponent.tsx` 742 行，新增后必须仍 <800；超出就把新增 UI 放进新组件再挂 1–2 行。

## Plan

1. 新增 `server/modules/discussions/discussion.routes.ts`：把 AC-474 的 service、AC-475 的 records/lifecycle、AC-477 的 sidebar 查询接到真实 Express 路由（创建、按来源列出、结束/继续、打开/收回），复用现有鉴权中间件；不复制分片逻辑。
2. 在 `server/index.ts` 挂载 `/api/discussions`；用等量删行或 RECORDED CHANGE 保持该文件不高于基线。
3. 新增 `src/shared/context/DiscussionLaneContext.ts`（context/hook/服务端客户端，跨功能缝）与 `src/modules/discussions/DiscussionLaneHost.tsx`：宿主从 `WorkspaceMain` 接收 `selectedSession`/`selectedProject`/`onNavigateToSession`，提供当前讨论列表与创建/打开/收回动作；`WorkspaceMain` 用它包住 `ChatInterface`。
4. 在 `MessageComponent.tsx` 的 assistant 尾部控件区新增“开始讨论”按钮，消费 context；不修改 `ChatMessagesPane.tsx`。
5. 新增 `src/modules/sidebar/SidebarDiscussionCollection.tsx` 并在 `SidebarContent.tsx` 挂载：默认折叠，打开后在常规会话列表中作为带只读标记的项出现，收回后隐藏；动作调用真实 API。
6. 新增测试：
   - `server/modules/discussions/tests/discussions-routes.test.ts`：真实路由创建/列出/结束/继续/打开/收回；打开/收回不改变只读属性。
   - `src/modules/discussions/tests/discussionLaneWiring.test.tsx`：渲染真实 `WorkspaceMain` 接线（或与其等价的真实组件树）＋真实 `MessageComponent`＋真实 `SidebarContent`，断言入口出现、侧栏默认收纳、打开/收回走 API；负对照：移除宿主挂载或只在组件内 mock 时测试必须红。
7. 不改 AC-474/475/476/477 已交付模块的语义；如必须调整其导出面，先用 task_write 把对应文件加入 Touches。

## AC

- [x] AC1 `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` 退出码 0，tests>0、fail=0；测试挂载真实应用组件树而非仅渲染新组件。
- [x] AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-routes.test.ts` 退出码 0，tests>0、fail=0；覆盖创建、列出、结束、继续、打开、收回。
- [x] AC3 负对照：移除 `WorkspaceMain` 的宿主挂载、或把侧栏收纳改成纯前端过滤，测试必须红；记录两臂输出。
- [x] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`server/index.ts` 行数不高于 oversize 基线；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计；机械 anti-drift 以 merge-target 为准）。

## DoD

- 真实应用可达：在 goal 分支构建的应用中，assistant 尾部有讨论入口，侧栏有默认折叠的讨论集合，打开/收回可逆；操作由真实 API 驱动，不是前端假数据。
- 不修改 `ChatInterface.tsx`、不增加 `ChatMessagesPane.tsx` 行数；分片模块语义不被重写。
- 改动范围与 Touches 一致；若接线发现分片接口不足，停下并写清缺口，不用 mock 掩盖。

## Evidence

- AC1 `npx vitest run src/modules/discussions/tests/discussionLaneWiring.test.tsx` → `✓ (3 tests)` / `Tests 3 passed (3)`（merge develop 后复跑仍 3/3）；同批 `discussionLaneSwitch.test.tsx` 7/7、`sharedLayerIsolation.test.tsx` 1/1 绿。树内为真实 `WorkspaceMain`（含真实 `ChatInterface`/`ChatMessagesPane`/`MessageComponent`）+ 真实 `SidebarContent`/`SidebarDiscussionCollection`，只替换其它标签页与 chat session/provider/composer hooks；fetch 为按真实路由语义存储/返回记录、打开/收回 POST 后才改变视图的假服务端。
- AC2 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-routes.test.ts` → `tests 5 / pass 5 / fail 0`（merge develop 后复跑同读数）；覆盖 create/list/end/continue/open/return 与 404/400/409 拒绝。
- AC3 臂 A（移除 `WorkspaceMain` 的 `<DiscussionLaneHost>` 挂载）→ `Tests 2 failed | 1 passed`：`the assistant answer offers the lane entry … → the assistant bar must offer the discussion entry` 与 `a discussion created in the chat tree reaches the sidebar tree → The expression evaluated to a falsy value`；臂 B（`SidebarDiscussionCollection` 改为纯前端、不调用路由）→ `Tests 1 failed | 2 passed`：`open must reach the API; calls: `（空）。两臂改动均已还原，还原后 3/3 绿。
- AC4 `npm run typecheck` exit 0（三份 tsconfig，本轮断环改动后复跑）；`npm run lint` exit 0（本轮复跑，仅既有 warning）；`server/index.ts` = 2980 行（维持基线）；改动文件集合与下方 Touches 一致（`DiscussionLaneContext.ts` 以 git rename 从 `src/modules/discussions/` 移到 `src/shared/context/`）。
- AC4 / 前端目录环（上一轮 suite 唯一任务引入红）：`frontend-import-cycle-budget` 在修复前实测 `modules/chat, modules/chat/export, modules/chat/transcript, modules/discussions` 目录 SCC（module 级 `modules/chat ↔ modules/discussions`）；断环方式为把跨功能缝 `DiscussionLaneContext` 移入 `src/shared/context`，`MessageComponent` 改读 `@/shared/context/DiscussionLaneContext`，discussions 模块保留 host/switcher/真实 API 客户端、switcher 仍经 `@/modules/chat` barrel 取渲染器（单向）。修复后该文件 `tests 15 / pass 15 / fail 0`，目录 SCC 为空、module SCC 为空、`src/shared` 文件与实体 SCC 均为空、全树文件 SCC 仍为已钉的 3 组。`architecture-ratchet.test.ts` 9/9、`cloudpit-goal-exit-gate.test.ts` 9/9 绿（directory arm measured=107 frozen=108）。anti-drift Touches：rename 的删除侧路径同样登记在 Touches。

## ADR-007 暗轴记录

该轴仍暗,理由:为断开 frontend-import-cycle-budget 钉为 0 的 src 目录环（chat/transcript→discussions→chat），只把讨论 lane 的 context 缝从 modules/discussions 移到既有 shared/context（去掉 chat→discussions 一条边，未新增包/目录 SCC），L_D/L_G 无新读数。

## Touches

- server/modules/discussions/discussion.routes.ts (new)
- server/modules/discussions/tests/discussions-routes.test.ts (new)
- server/index.ts
- src/shared/context/DiscussionLaneContext.ts (new)
- src/modules/discussions/DiscussionLaneContext.ts (deleted, git rename into src/shared/context/)
- src/modules/discussions/DiscussionLaneHost.tsx (new)
- src/modules/discussions/index.ts (new)
- src/modules/discussions/tests/discussionLaneWiring.test.tsx (new)
- src/modules/sidebar/SidebarDiscussionCollection.tsx (new)
- src/modules/sidebar/SidebarContent.tsx
- src/modules/sidebar/index.ts
- src/modules/project-workspace/WorkspaceMain.tsx
- src/modules/project-workspace/index.ts
- src/modules/chat/transcript/MessageComponent.tsx
- tasks/gap-discussion-lane-app-integration.md

## Blocker

**2026-11-29T17:00:47.826Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/frontend-import-cycle-budget.test.ts:   AssertionError [ERR_ASSERTION]: src directory cycles do not match the committed baseline. A cycle may only shrink: when one is genuinely closed, lower CYCLE_GROUPS here and the committed JSON in the same commit. Never add a member or a group to accommodate a red reading. [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/shared/tests/frontend-import-cycle-budget.test.ts,server/shared/tests/frontend-import-cycle-budget.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：3719ae50-37e7-42fb-a0e7-6424afe43f97
- 处理：本轮已把跨功能 context 缝移入 `src/shared/context` 断开该目录环（不改 ratchet 基线），见 Evidence 最后一条；待机械 fan-in 复验。
