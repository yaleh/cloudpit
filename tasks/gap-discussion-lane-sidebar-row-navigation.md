---
id: gap-discussion-lane-sidebar-row-navigation
title: 讨论侧栏行导航缺失：把 0357a7484 的 app-id 行导航与来源主会话解析移植到 goal
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-477
---
## Proposal

最终候选 `d69a989175d6658af4ef078ab2aa1a414c763c93` @ `http://127.0.0.1:30726` 实测：AC3 通过；冷刷新（AC4）已修好；真实发送返回 `ACCEPTANCE_OK`（模型 `v4.1flash-anthropic`，无 400），发送后 `/api/projects` 不含 fork provider id（fork 抑制有效）。唯一剩余的技术缺口是**侧栏行导航**：

- goal 的 `SidebarDiscussionCollection.tsx` 把讨论行标签渲染成 `<span>`，没有 `data-discussion-open-route`，点击标签不导航；只有 `Open`/`Return` 切换侧栏可见性，URL 始终停在主会话。
- `0357a7484` 分支有这块修复（`onOpenDiscussion` prop、`navigateToDiscussion(sessionId)`、行标签改为带 `data-discussion-open-route` 的 button）以及 `discussionCollectionNavigation.test.tsx`；goal 上没有该测试。

本任务只移植**侧栏导航与来源主会话解析**这一块。注意：`git diff goal 0357a7484` 里 `MessageComponent.tsx` 和 `discussions-send-path.test.ts` 的差异是 develop 分叉/旧分支状态，**不得移植**（会回退 codebuddy 修复并删掉发送测试）。绑定 AC-477，并复跑 AC-480 wiring。

## Plan

1. 以 `git show 0357a7484:src/modules/sidebar/SidebarDiscussionCollection.tsx` 与 `.../discussionCollectionNavigation.test.tsx` 为参考，只移植：行标签 button、`data-discussion-open-route={item.sessionId}`、`onOpenDiscussion` prop、`navigateToDiscussion()`（honor `__ROUTER_BASENAME__`）、以及“查看讨论时集合按来源主会话解析”的逻辑。
2. 保持 `Open`/`Return` 的现有真实 API 行为与幂等；行标签导航目标必须是 discussion 的 **application session id**，绝不能是 provider fork id。
3. 新增 `src/modules/sidebar/tests/discussionCollectionNavigation.test.tsx`（基于 0357a7484 版本，适配当前 goal 树）：断言点击行导航到 app id、Open/Return 调用真实 API、集合在主线下默认折叠、在讨论页解析来源主会话。
4. 负控：移除 `data-discussion-open-route` 的导航或把目标改成 fork id 时，测试必须红。
5. 复跑 `discussionLaneWiring`、`projectsStateDeepLinkTier1`、讨论服务端判据与 `npm run typecheck`。
6. 若起测试服务，用完立即停止并确认无 listener；不复用 30723/30724/30725/30726/20045。

## AC

- [x] 点击侧栏讨论行导航到 `/session/<app discussion id>`，不是 provider fork id；`npx vitest run src/modules/sidebar/tests/discussionCollectionNavigation.test.tsx` exit 0。
- [x] 集合在主线下默认折叠；Open/Return 可逆且调用真实 API（/open、/return 200）；查看讨论页时集合按来源主会话解析，不消失。
- [x] 负控：移除导航或改用 fork id 时测试必须红；恢复后绿。
- [x] `npm run typecheck` exit 0；`discussionLaneWiring` 与 deep-link 判据全绿。
- [x] 无服务残留；不停止、不复用旧实例端口。

## DoD

- 真实应用树中，从侧栏 Discussions 行点击可进入讨论页；地址栏是 application id；Open/Return 仍可逆；fork 永不成为导航目标。
- 修复在 goal 分支上存在，并由导航测试与负控钉住。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只改既有 sidebar 组件与其测试，不新增目录或包边界，L_D/L_G 无新读数。

## Touches

- src/modules/sidebar/SidebarDiscussionCollection.tsx (new)
- src/modules/sidebar/tests/discussionCollectionNavigation.test.tsx (new)
- src/modules/discussions/index.ts (new)
- tasks/gap-discussion-lane-sidebar-row-navigation.md

## 验证记录

- AC1：`npx vitest run src/modules/sidebar/tests/discussionCollectionNavigation.test.tsx` → 4 passed（exit 0）。断言行按钮 `data-discussion-open-route = discussion-app-1` 且 `!= provider-fork-1`；无注入 handler 时 `location.assign` 收到 `/app/session/discussion-app-1`（honor `__ROUTER_BASENAME__`）。
- AC2：同文件断言主线下 `data-discussion-collapsed="true"` 且未渲染列表；Open → `setVisibility(row, true)`、Return → `setVisibility(row, false)` 且每次重读列表；讨论页 `fetchDiscussionList` 以来源主会话 `mainline-1` 调用，集合不消失。服务端 `/open`、`/return` 路由：`server/modules/discussions/tests/*` + `chat-discussion-send.test.ts` → 37 passed / 0 failed。
- AC3：负控 A 移除 `data-discussion-open-route` 属性 → 2 failed / 2 passed；负控 B 把属性与 onClick 目标改为 `providerSessionId`（fork id）→ 2 failed / 2 passed；还原后 4 passed。
- AC4：`npm run typecheck` exit 0；`npx vitest run` `discussionLaneWiring.test.tsx` + `projectsStateDeepLinkTier1.test.tsx` + 本任务测试 → 3 files / 11 tests passed。
- AC5：未启动任何服务；`ss -ltnp` 在 30723/30724/30725/30726/20045 无 listener；无进程以本 worktree 为 cwd。
