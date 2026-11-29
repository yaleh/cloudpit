---
id: gap-discussion-lane-read-only-anchor
title: 讨论 lane 服务端骨架：锚定 fork 前缀在活 writer 下准确截止，只读策略跨轮次/恢复生效
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-474
---
## Proposal

实现讨论功能风险最高的服务端切片：从主线锚点创建讨论会话，服务端强制只读，且只读策略在后续轮次、冷启动与恢复后仍然有效；同时证明主线持续追加 transcript 时，讨论继承的前缀准确截止在锚点。本任务不做 UI，不重复实现 fork：复用现有 `server/modules/providers/list/claude/claude-fork.provider.ts` 的 `upToMessageId` 能力。

只读不能依赖 `allowedTools`（它只是自动批准列表）或单一 `permissionMode`；必须在讨论运行时的每一轮 start/resume 应用服务端拥有的工具策略，禁止写文件、执行型 Bash、执行型 Agent/Workflow 与可写 MCP。若需要改现存 runtime seam，先通过 task_write 把该文件加入 Touches 再修改，避免 anti-drift。

## Plan

1. 新增 `server/modules/discussions/discussion-read-only-policy.ts`：定义讨论可用工具集合（Read/Glob/Grep + 明确只读 MCP），以及禁止集合；导出 `applyDiscussionReadOnlyPolicy(options)`，在首次启动与恢复时都调用；不提供绕过分支。
2. 新增 `server/modules/discussions/discussion-lane.service.ts`：`createDiscussion({sourceSessionId, anchorId})` 校验来源与锚点，调用现有 fork provider 生成独立会话，记录来源会话/原始锚点/活跃状态，返回讨论会话；`startOrResume(discussionId)` 每次都套用只读策略。
3. 新增 `server/modules/discussions/tests/discussions-readonly-anchor.test.ts`：真实创建讨论并模拟重启/恢复；断言 (a) 首轮与恢复后策略都在；(b) 写工具/执行型工具被拒；(c) 主线追加消息后讨论前缀仍截止在锚点；(d) 负对照：去掉策略或把锚点偏移一帧，测试必须红。
4. 不修改产品 UI；改动只限 Touches。若实现必须触碰 runtime provider，先用 task_write 补充该文件到 Touches。

## AC

- [ ] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/discussions/tests/discussions-readonly-anchor.test.ts` 退出码 0，tests>0、fail=0。
- [ ] AC2 测试内含负对照：移除只读策略、或将锚点改为下一帧，均使其变红；记录两臂输出。
- [ ] AC3 `npm run typecheck`、`npm run lint` 退出码 0。
- [ ] AC4 `git diff --name-only develop...HEAD` 只含本任务 Touches 的路径；`git status --porcelain` 为空。

## DoD

- 真实创建讨论并证明：服务端只读策略跨首轮/恢复生效；主线持续写入时前缀不泄露；写工具与执行型工具确实被拒，不是仅提示词约束。
- 复用现有 fork provider；不复制 fork 实现；改动范围与 Touches 一致。
- 若发现现有 runtime 无法在不碰产品代码的情况下强制只读，停下并 park needs-human，写清缺口与拟改文件，不降级为 `allowedTools` 或 UI 标签。

## Touches

- server/modules/discussions/discussion-read-only-policy.ts (new)
- server/modules/discussions/discussion-lane.service.ts (new)
- server/modules/discussions/tests/discussions-readonly-anchor.test.ts (new)
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-discussion-lane-read-only-anchor.md
