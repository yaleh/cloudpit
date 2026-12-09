---
id: gap-transcript-follow-subpixel-reattach-and-settle
title: 修复 transcript sub-pixel 上滚误 reattach 与初始 settle / scroll echo 竞态
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

在线复核已复现：会话页从底部使用 precision touchpad / 平滑滚轮小幅向上滚时，scrollTop 在底部附近来回，未显示“Scroll to bottom”，并反复写回 scrollHeight。单条 scroll report 小于 1px 时方向判断不认作上滚，但 near-bottom 分支仍将跟随状态清回 false；延迟 scrollToBottom 随后把视口拉回底部。会话初始内容 reflow 时，无条件运行的初始 settle 也可能覆盖读者的上滚；对没有实际改变 scrollTop 的程序写入计数则可能留下不存在的 echo，后续 scroll report 会被误吞。

<!-- dedup-ref -->Related landed work: `gap-transcript-follow-small-gesture-detaches` 已实现基于输入意图的滚动跟随所有权；本任务针对 sub-pixel 首步上滚 reattach，以及初始 settle / no-op echo 两个尚未覆盖的竞态，不重复该任务已落地的行为。

实现 A+B+C+D，集中修复 `src/modules/chat-session/hooks/useChatSessionState.ts`：A) 在 scroll listener 中仅允许真实向下移动且到达 near-bottom 的 report 清除 detached 状态；向上 report（包括方向容差内的小步）不得重新 attach。B) wheel 向上时，当 pane 还有旧消息或 pane 本身可滚动，立即 detach；因此所有分页已加载但仍可滚动的长会话也不会将小步上滚当成 follow。C) 初始 scroll settle 每帧先检查用户意图；检测到 detached 后终止 settle；session reset 同步重置 ref，避免新旧会话状态交错。D) 程序化写入只在 scrollTop 实际改变时增加待匹配的 programmatic scroll echo 数，no-op 写入不应留下待消费 echo。

用 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 增加/扩展回归：sub-pixel wheel-up 保持 detached 且延迟任务零次拉回；方向负控证明向下到 near-bottom 仍可 reattach；pane 已可滚动但 `hasMoreMessages=false` 时 wheel-up 仍 detach；初始 settle 在用户上滚后停止继续写底；no-op 程序写入后，真实输入驱动的 scroll report 不会被旧 echo 吞掉。保留现有 prepend restore、search jump、browser anchoring 与 content-growth ownership 语义。

本任务不解决原生滚动条 thumb 拖动的输入归因问题；不改真实浏览器滚动条 UI、不改分页窗口或 search jump 机制。该问题需单独设计其输入来源判定及验收。

## AC

- [ ] `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 退出码 0；新增回归覆盖 sub-pixel detach、向下 near-bottom reattach、已加载完但 pane 可滚动时的 wheel detach、初始 settle 尊重用户上滚、no-op programmatic write 不吞后续用户 scroll report；保留用例全部通过。
- [ ] `npm run typecheck` 退出码 0。
- [ ] `bash scripts/test.sh --for-task gap-transcript-follow-subpixel-reattach-and-settle --allow-thin` 退出码 0，scoped suite 命中 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`，并报告 `suite-scope-check PASS`。
- [ ] `src/modules/chat-session/hooks/useChatSessionState.ts` 中 detached 状态仅能由明确的向下到 near-bottom 输入路径清除；wheel-up 的同步 detach 覆盖 `hasMoreMessages` 和 pane 可滚动两种情况；初始 settle 检查 detached ref；echo 计数只在 scrollTop 改变后递增。对应源码断言在提交树上可检索，且本 AC 首条测试验证相应行为。
- [ ] 本任务代码提交经 worker-driver fan-in：develop 合并、delta 与 typecheck/scoped/full-suite 门通过后 fast-forward 落到 develop；任务执行记录包含实际 fan-in 结果，不以测试计划或本地分支提交代替落地。

## DoD

交付必须是在 task branch 中提交的源码和回归测试，并经本工作区 worker-driver 的真实 fan-in 落到 develop。fan-in 必须实际执行 develop merge、delta 判定、typecheck、声明的 scoped 门、全量 suite 与 fast-forward；任一门失败不得将任务标记 done。落地后在 develop 上复跑 scoped 测试和 `npm run typecheck`，保存退出码及命令输出摘要作为证据。任务完成以实现与测试已合入、所有 AC 有实测通过证据为准，不以 task branch commit 或 task 状态本身为完成证据。

## Touches

- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- tasks/gap-transcript-follow-subpixel-reattach-and-settle.md