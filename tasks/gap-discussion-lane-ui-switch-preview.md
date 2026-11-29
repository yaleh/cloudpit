---
id: gap-discussion-lane-ui-switch-preview
title: 主线/讨论切换与预览：窄屏单内容区切换、静态预览、草稿/发送目标隔离、手机返回
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-476
---
## Proposal

实现窄屏优先的主线/讨论切换与预览交互，复用现有 transcript 展示与复制组件，不把讨论变成可写会话。基础形态是单内容区切换：顶部显示主线与讨论的上下排列行，每行带来源锚点与最新 transcript 静态预览（可主动展开滚动）；窄屏切换时主线与讨论各自的草稿、滚动位置、选择与发送目标不串线；手机返回路径回到正确的线/位置。宽屏并排仅作为后续可选增强，不在本任务做默认。

## Plan

1. 新增 `src/modules/discussions/DiscussionLaneSwitcher.tsx`：渲染主线/讨论行、锚点标签、最新预览、切换与返回；复用现有消息展示与复制控件，不新造 transcript 渲染器。
2. 新增 `src/modules/discussions/hooks/useDiscussionLanes.ts`：绑定讨论列表与当前线；状态所有权放在 React-free controller 或 hook 内的单一 owner，避免与主线 composer/model 状态共享。
3. 新增 `src/modules/discussions/tests/discussionLaneSwitch.test.tsx`：窄屏切换、预览静态/展开、草稿与发送目标隔离、手机返回路径；负对照：把两条线的草稿或发送目标合并时测试必须红。
4. 不改现有 ChatInterface 的全局状态语义；如必须挂载，先通过 task_write 把该文件加入 Touches，避免 anti-drift。

## AC

- [ ] AC1 `npx vitest run src/modules/discussions/tests/discussionLaneSwitch.test.tsx` 退出码 0，tests>0、fail=0。
- [ ] AC2 测试覆盖：主线↔讨论切换、最新预览、展开滚动、草稿隔离、发送目标归属、手机返回路径。
- [ ] AC3 负对照：共用同一 composer/draft scope 或把讨论发送到主线时测试必须红；记录两臂。
- [ ] AC4 `npm run typecheck`、`npm run lint` 退出码 0；`git diff --name-only goal/GOAL-057...HEAD` 只含本任务 Touches 的路径（goal 分支既有落地不计；机械 anti-drift 以 merge-target 为准）。

## DoD

- 真实交互可操作：用户能看见列表与预览、切换回主线、在窄屏返回正确位置；讨论仍只读，复制结论由用户手动完成。
- 不把宽屏并排作为默认；不修改主线执行语义；改动范围与 Touches 一致。

## Touches

- src/modules/discussions/DiscussionLaneSwitcher.tsx (new)
- src/modules/discussions/hooks/useDiscussionLanes.ts (new)
- src/modules/discussions/tests/discussionLaneSwitch.test.tsx (new)
- src/modules/chat/index.ts
- tasks/gap-discussion-lane-ui-switch-preview.md