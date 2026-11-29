---
id: gap-discussion-lane-sidebar-containment
title: 侧栏收纳与可逆打开：默认隐藏讨论、按主线折叠集合、打开/收回幂等且不挤占普通会话
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-477
depends_on:
  - gap-discussion-lane-records-lifecycle
---
## Proposal

实现侧栏收纳与可逆打开的服务端查询语义：讨论默认不逐条进入常规会话列表；每条主线最多增加一个可折叠的“讨论”集合；用户在讨论上选择“在主界面打开”后，讨论作为带只读标记的会话项出现在侧栏，选择“收回”后从常规列表隐藏但保留历史。打开/收回只改变可见性，不改变只读属性、不删除历史、不改结束状态。关键是后端分页/计数/排序不得被讨论挤占，前端过滤不算实现。

## Plan

1. 新增 `server/modules/discussions/discussion-sidebar.ts`：按主线聚合讨论、计算默认可见集合/折叠集合、处理 openInMain/returnToLane 的可见性写入；常规会话列表查询排除未打开的讨论。
2. 新增 `server/modules/discussions/tests/discussions-sidebar.test.ts`：未打开讨论不出现在常规列表；打开后出现且只出现一次；收回后隐藏但历史可读；结束/活跃与可见性解耦；大量讨论不挤掉普通会话的分页/计数。
3. 不改现有侧栏组件；如需要前端接线，先通过 task_write 把对应文件加入 Touches。
4. 不改讨论只读策略与生命周期语义；只动可见性。

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-sidebar.test.ts` 退出码 0，tests>0、fail=0。
- [x] AC2 测试覆盖：默认隐藏、折叠集合、打开/收回幂等、历史保留、分页/计数不被讨论挤占。
- [x] AC3 负对照：仅在前端过滤（后端仍返回讨论）或收回时删除历史，测试必须红；记录两臂。
- [x] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计；机械 anti-drift 以 merge-target 为准）。

## DoD

- 真实查询可证明：未打开讨论不在常规列表；打开/收回可逆且幂等；讨论不改变只读属性、不删除历史。
- 收纳发生在后端查询层，不是前端隐藏；改动范围与 Touches 一致。

## 验证记录

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-sidebar.test.ts` → exit 0，`ℹ tests 11`、`ℹ pass 11`、`ℹ fail 0`。
- AC2 覆盖腿：(a) 未打开的讨论不在常规流、集合默认折叠；(b) 同一主线 3 条讨论跨 2 个锚点仍只有 1 个 collection（`collapsed:true`、anchors 去重、discussions 3 项）；(c) `openInMain`/`returnToLane` 重复调用 `changed:false` 且返回同一数组（idempotent）；(d) 打开后 `openedDiscussions` 恰好 1 项、带 `readOnly:true`，普通页与 `total` 不变，该会话 id 在普通+已打开集合里只出现一次；(e) 收回后记录与 `history`/`endedAt` 保留、`readOnly` 与 `active` 不变，历史视图仍列出；(e2) 结束/活跃与可见性解耦；(f) 普通排序 newest-first、平局按 id 稳定，讨论行不重排普通项；(g) 40 条普通会话 + 200 条讨论（再叠加 200 条）时首页仍是同样 10 条普通会话、`ordinary.total=40`、`counts.ordinarySessions=40` 不变，任一普通页不含 `disc-*`。
- AC3 两臂（测试内 console 输出）：`[ac3-arm-a] frontend-only violations=["disc-1"] (non-empty ⇒ red); query-layer violations=[] (empty ⇒ green)`；`[ac3-arm-b] destructive-return violations=["record r-1 is gone"] (non-empty ⇒ red); real-return violations=[] (empty ⇒ green)`。两条坏臂都经同一不变量断言 `assert.throws` 判红。
- AC4：`npm run typecheck` exit 0；`npm run lint` exit 0（新目录 `npx oxlint server/modules/discussions` 无告警）。机械 anti-drift（`--merge-target goal/GOAL-057`，口径为 `git log --name-only HEAD --not goal/GOAL-057 develop`，即本任务自有提交）读数：`ANTI-DRIFT OK: task gap-discussion-lane-sidebar-containment — 5 actual file(s), all within declared Touches (5 glob(s))`，恰为下列 5 个 Touches 路径。注：merge develop 后 `git diff --name-only goal/GOAL-057...HEAD` 还会列出 develop 在 goal tip 之后的新提交（其它任务/目标的既有落地），这些不是本任务改动；AC 括号约定以机械 anti-drift 为准。
- 新目录登记：`modules/discussions` 加入 `server/shared/tests/cloudpit-goal-exit-gate.test.ts` 的 `GATE_DIRECTORY_PIN` 与 `cloudpit-goal-exit-gate.baseline.json`（同一记录变更）；新目录无出边、无其它 modules 目录入边（AC-394 叶子规则），`cloudpit-goal-exit-gate.test.ts` 与 `server-import-cycle-budget.test.ts` 实跑 exit 0。
- DoD：收纳发生在后端查询层——`listRegularSessions`/`resolveDiscussionSidebar` 在分页与计数之前剔除全部讨论会话，已打开讨论走独立的 `openedDiscussions` 流，故计入侧栏但不占普通页；打开/收回只写 `sidebarVisible`，其余字段由 spread 原样保留。

该轴仍暗,理由:本任务只新增讨论侧栏的后端查询层与其判据，不产出领域数据生成或架构生成的量化读数，L_D/L_G 两轴没有本轮可比数值。

## Touches

- server/modules/discussions/discussion-sidebar.ts (new)
- server/modules/discussions/tests/discussions-sidebar.test.ts (new)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-discussion-lane-sidebar-containment.md