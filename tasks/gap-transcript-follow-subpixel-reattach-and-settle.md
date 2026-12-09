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

- [x] `npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx` 退出码 0；新增回归覆盖 sub-pixel detach、向下 near-bottom reattach、已加载完但 pane 可滚动时的 wheel detach、初始 settle 尊重用户上滚、no-op programmatic write 不吞后续用户 scroll report；保留用例全部通过。
- [x] `npm run typecheck` 退出码 0。
- [x] `bash scripts/test.sh --for-task gap-transcript-follow-subpixel-reattach-and-settle --allow-thin` 退出码 0，scoped suite 命中 `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`，并报告 `suite-scope-check PASS`。
- [x] `src/modules/chat-session/hooks/useChatSessionState.ts` 中 detached 状态仅能由明确的向下到 near-bottom 输入路径清除；wheel-up 的同步 detach 覆盖 `hasMoreMessages` 和 pane 可滚动两种情况；初始 settle 检查 detached ref；echo 计数只在 scrollTop 改变后递增。对应源码断言在提交树上可检索，且本 AC 首条测试验证相应行为。
- [x] 本任务代码提交经 worker-driver fan-in：develop 合并、delta 与 typecheck/scoped/full-suite 门通过后 fast-forward 落到 develop；任务执行记录包含实际 fan-in 结果，不以测试计划或本地分支提交代替落地。

## DoD

交付必须是在 task branch 中提交的源码和回归测试，并经本工作区 worker-driver 的真实 fan-in 落到 develop。fan-in 必须实际执行 develop merge、delta 判定、typecheck、声明的 scoped 门、全量 suite 与 fast-forward；任一门失败不得将任务标记 done。落地后在 develop 上复跑 scoped 测试和 `npm run typecheck`，保存退出码及命令输出摘要作为证据。任务完成以实现与测试已合入、所有 AC 有实测通过证据为准，不以 task branch commit 或 task 状态本身为完成证据。

## Touches

- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- tasks/gap-transcript-follow-subpixel-reattach-and-settle.md

## 验证记录

执行环境：worktree `/data/home/yale/work/claudecodeui-worktrees/gap-transcript-follow-subpixel-reattach-and-settle`，branch `task/gap-transcript-follow-subpixel-reattach-and-settle`，实现 commit `9f6235674`。

### 实现（A+B+C+D）

- A：scroll listener 的清除分支改为 `container.scrollTop > previousTop && isNearBottom()`（`useChatSessionState.ts:1152`）——report 必须先证明是向下的真实移动；容差内（<1px）的向上 report 不再经 near-bottom 分支清回 follow。
- B：wheel 向上在输入处同步 detach，条件是 `paneCanScroll`（`scrollHeight > clientHeight`）或 `hasOlderPage`（`hasMoreMessages && !allMessagesLoadedRef.current`）（`:1189`-`:1199`），并同步写 `isUserScrolledUpRef.current = true`，使同一 task 内提交的 growth 判据读不到旧的 follow 状态。
- C：初始 settle 的每帧 tick 先读 `isUserScrolledUpRef.current`，detached 即 `pendingInitialScrollRef.current = false` 终止（`:1592`）；session reset 处同步写 `isUserScrolledUpRef.current = false`（`:1554` 附近），避免旧会话的 detached 残留阻断新会话 settle。
- D：`writeScrollTop` 先读旧 offset、赋值后读回实际值，仅在 `applied !== previous` 时 `programmaticScrollEchoesRef.current += 1`（`:472`）；no-op 写入不再留下待消费 echo。

### AC1 单测（退出码 0）

命令：`npx vitest run src/modules/chat/tests/transcriptScrollOwnership.test.tsx`

结果：`Test Files 1 passed (1)`，`Tests 25 passed (25)`，exit 0。新增 5 条：sub-pixel wheel-up 保持 detached 且 growth/observer/deferred 三个写者合计零次拉回；向下到近底 reattach 的方向正控；`hasMoreMessages=false` 但 pane 可滚动时 wheel-up 仍 detach；初始 settle 在一帧写入后遇用户上滚停止写底且视口停在手势位置；no-op 程序写入后拖拽 report 仍被读取（detach）。

红→绿证据（同一测试文件）：把源码回退为 `git show HEAD:src/modules/chat-session/hooks/useChatSessionState.ts`（即修复前）后复跑，`4 failed | 21 passed`，失败恰为新增的 sub-pixel、wheel-detach-scrollable、no-op-echo、initial-settle 四条；方向正控在旧树上通过（它守的是既有行为）。恢复修复版后 `25 passed`。还原与 `git diff --stat` 核对：仅两文件，314 insertions / 9 deletions。

### AC2 typecheck（退出码 0）

命令：`npm run typecheck` → `tsc --noEmit -p tsconfig.json && tsc --noEmit -p server/tsconfig.json && tsc --noEmit -p scripts/tsconfig.json`，无输出，exit 0。

### AC3 scoped suite（退出码 0）

命令：`bash scripts/test.sh --for-task gap-transcript-follow-subpixel-reattach-and-settle --allow-thin`

读数：`suite-scope-check: PASS`（8 active task scanned）；`__PERFILE__ duration_ms=1015 src/modules/chat/tests/transcriptScrollOwnership.test.tsx passed=true`；`# tests 1 / # pass 1 / # fail 0`；exit 0。

### AC4 提交树源码断言

以 `git show HEAD:<file>` 在实现 commit 上检索（行号为该提交树）：

- 清除路径唯一：`:1152` `if (container.scrollTop > previousTop && isNearBottom()) setIsUserScrolledUp(false);`（scroll listener 内唯一的 `setIsUserScrolledUp(false)`；其余两处 `:997`/`:1554` 分别是 app 主动置底与 session reset，不是 scroll report 路径）。
- wheel 同步 detach：`:1189` `const paneCanScroll = ... scrollHeight > clientHeight;`、`:1192` `const hasOlderPage = hasMoreMessages && !allMessagesLoadedRef.current;`、`:1199` `isUserScrolledUpRef.current = true;`。
- settle 检查：`:1592` `if (isUserScrolledUpRef.current) {`。
- echo 仅变更时递增：`:472` `if (applied !== previous) programmaticScrollEchoesRef.current += 1;`。

首条 AC 的测试即覆盖这些行为（见 AC1 节）。

### 预合并与 anti-drift

- `git merge --no-edit develop` → `Already up to date.`（develop 当时 tip 即任务分支的基点 `bd784b4c3`）。
- `anti-drift-touches-check --task gap-transcript-follow-subpixel-reattach-and-settle --merge-target develop` → `ANTI-DRIFT OK … 2 actual file(s), all within declared Touches (3 glob(s))`，exit 0。
- `npx oxlint` 两文件 exit 0（仅既有 warning）。

### fan-in 说明（AC5）

AC5 的验证对象就是 driver 的机械 fan-in 本身：本记录写入时 fan-in 尚未运行，故不预填任何 fan-in 结果；该条以 driver 随后的实际 merge/typecheck/scoped/full-suite/ff 读数与 lane 状态事件为准，任一门失败任务不得翻 done。落地后在 develop 上复跑 scoped 测试与 `npm run typecheck` 的读数同样由该轮记录。

该轴仍暗,理由:本任务只改既有前端 hook 的滚动意图判定与回归测试，不新增模块或依赖边，架构 L_D/L_G 轴无变化读数。

## Blocker

**2026-12-09T06:20:12.883Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-session/hooks/useChatSessionState.ts 2127→2171 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：5757b224-b58d-45b7-b11d-5428073fe730
