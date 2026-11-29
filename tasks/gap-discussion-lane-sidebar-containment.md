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

- [ ] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-sidebar.test.ts` 退出码 0，tests>0、fail=0。
- [ ] AC2 测试覆盖：默认隐藏、折叠集合、打开/收回幂等、历史保留、分页/计数不被讨论挤占。
- [ ] AC3 负对照：仅在前端过滤（后端仍返回讨论）或收回时删除历史，测试必须红；记录两臂。
- [ ] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务自有改动（goal 分支既有落地不计；机械 anti-drift 以 merge-target 为准） Touches。

## DoD

- 真实查询可证明：未打开讨论不在常规列表；打开/收回可逆且幂等；讨论不改变只读属性、不删除历史。
- 收纳发生在后端查询层，不是前端隐藏；改动范围与 Touches 一致。

## Touches

- server/modules/discussions/discussion-sidebar.ts (new)
- server/modules/discussions/tests/discussions-sidebar.test.ts (new)
- tasks/gap-discussion-lane-sidebar-containment.md