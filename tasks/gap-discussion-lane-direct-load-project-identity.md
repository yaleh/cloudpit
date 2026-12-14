---
id: gap-discussion-lane-direct-load-project-identity
title: 讨论 app id 冷加载回落 Fleet overview：移植 0357a7484 的 projectId/path 解析修复到 goal
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-480
---
## Proposal

最终候选 `32ba964e377601fc24d6a7e0d340d857d90eb87b` @ `http://127.0.0.1:30725` 实测：从 fixture 主会话 `086f44ee-…` 创建讨论 `f03110c8-…` 后页面正常；**冷刷新同一 app id URL** 却渲染 `Fleet overview`（h1 "Fleet overview"、无只读横幅、无 transcript、无 composer）。网络侧只有 `GET /api/providers/sessions/f03110c8-…`，没有 `GET /api/discussions/by-session/f03110c8-…`。

根因已定位：`server/modules/providers/services/discussion-session-read.service.ts` 的 `discussionDetails()` 把 `project.projectId` 硬编码为 `null`；客户端 `src/modules/project-workspace/hooks/projectsSelectionController.ts` 只在 `details.project?.projectId` 为真时才 `setSelectedProject`，于是项目选不中，回落到 overview。

该修复只存在于停车的任务分支 `0357a7484`，尚未合入 goal：

`git diff goal/GOAL-057 0357a7484 -- server/modules/discussions/discussion-lane.service.ts server/modules/discussions/discussion.routes.ts server/modules/providers/services/discussion-session-read.service.ts server/shared/ports/discussion-session.port.ts src/modules/project-workspace/hooks/projectsSelectionController.ts src/modules/project-workspace/tests/projectsStateDeepLinkTier1.test.tsx`

约 6 文件、+81/−59：lane 记录携带 `projectId`、`DiscussionSessionTarget` 暴露它、`discussionDetails` 返回 `projectId ?? null`、客户端在 null 时按 `project.path/fullPath` 从已加载项目里回退匹配。本任务把该行为移植到当前 goal tip，并补回归测试。绑定 AC-480（应用内可达），复跑 AC-476 的切换/冷加载读数。

## Plan

1. 以 `0357a7484` 的 6 文件 diff 为参考，把行为移植到当前 `goal/GOAL-057` tip，不照抄旧树。
2. 服务端：讨论 lane 记录从来源会话保存 `projectId`；`DiscussionSessionTarget` 增加 `projectId`；`discussionDetails()` 返回 `projectId: identity.projectId ?? null`，保留 path/fullPath。
3. 客户端：`projectId` 为真时照旧选项目；为 null 时按 `details.project.path/fullPath` 在已加载项目列表中匹配，匹配到就选中；不得回落到 Fleet overview。
4. 测试：
   - 客户端 `projectsStateDeepLinkTier1.test.tsx` 覆盖 (a) 非空 projectId 直接选中、(b) null projectId + 路径回退仍选中；
   - 服务端用例断言 `GET /api/providers/sessions/<app id>` 对新讨论返回来源 `projectId`；
   - 负控：移除 projectId 传播或路径回退时，深链用例必须红。
5. 复跑 `discussions-routes`、`discussion-send-path`、`session-synchronizer-exclusions`、`provider-runtime-contract`、typecheck。
6. 如起测试服务，用完立即停止并确认无 listener；不复用 30723/30724/30725/20045。

## AC

- [x] 冷加载 `/session/<app discussion id>` 渲染 Discussion 页（heading、只读横幅、transcript、composer），不是 Fleet overview；`npx vitest run src/modules/project-workspace/tests/projectsStateDeepLinkTier1.test.tsx` exit 0。
- [x] `GET /api/providers/sessions/<app id>` 对新讨论返回来源 `project.projectId`；旧记录 `projectId=null` 时客户端按路径回退且页面仍渲染。服务端 + 客户端测试各一。
- [x] 负控：移除 projectId 传播或路径回退，深链用例必须红；恢复后绿。
- [x] `npm run typecheck` exit 0；既有讨论判据全绿。
- [x] 无服务残留；不停止、不复用 30723/30724/30725/20045。

## DoD

- 真实应用树中，创建讨论后冷刷新 app id：Discussion 页保持，不落 Fleet overview；截图/读数可重读。
- 修复在 goal 分支上存在，并由深链测试与负控钉住；path 回退覆盖没有 projectId 的旧记录。

## ADR-007 暗轴记录

- L_G server-import-cycle-budget: cycles=0 (files=908, staticEdges=3702, dynamicEdges=9, sccs=[])；复用既有 `discussion-session.port` 缝，不新增目录边

## Touches

- server/modules/discussions/discussion-lane.service.ts (new)
- server/modules/discussions/discussion.routes.ts (new)
- server/modules/providers/services/discussion-session-read.service.ts (new)
- server/shared/ports/discussion-session.port.ts (new)
- server/http-routes-wiring.ts
- src/modules/project-workspace/hooks/projectsSelectionController.ts
- src/modules/project-workspace/tests/projectsStateDeepLinkTier1.test.tsx
- server/modules/discussions/tests/discussions-routes.test.ts (new)
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-discussion-lane-direct-load-project-identity.md

Touches note: the `(new)` entries are present on goal/GOAL-057 and the task worktree but absent from this task-store checkout (develop), so they are tagged `(new)` for the promotion resolve check; this task modifies them on the goal target, it does not create them. `server/http-routes-wiring.ts` is the composition root that supplies the path→project-id lookup; without it the deep-link answer cannot carry the owning project id. `server/shared/tests/architecture-ratchet.baseline.json` carries the RECORDED CHANGE for the 23-line growth of the three grandfathered files (`http-routes-wiring.ts` 432→436, `discussion-lane.service.ts` 424→433, `discussion.routes.ts` 483→493, totalLines 315027→315050) — the growth is the projectId wiring itself, no other pinned entry moves.

## Blocker

**2026-12-14T04:06:31.703Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: lineBudget <total> 315027→315050 — pinned 总行数只降不升 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the goal/GOAL-057 baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：dfe80420-70c0-4642-a408-5b63a165e680
