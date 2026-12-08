---
id: gap-ac199-foreground-row-deterministic-open-handshake
title: AC-199 判据固定 600ms 开门与 run attach 竞争：改为「先等前台工具落盘再开门」的握手，并把 DOM 前台行钉到持久化 id
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-199
---
## Proposal

AC-199 在此轮直跑为红（goal ledger evidence `at=2026-12-08T08:35:23.426Z`, `verdict=fail`, 失败点 `e2e/activity-dock-background.spec.ts:820`），而它的三个早期修复任务全部是 `done` —— 说明前一轮的修复没有保住这条判据。本条按失败 artifact 的机制重新立案，不重复实现既有修复。

**直接读数（失败 artifact `/home/yale/.cache/quay-e2e-tmp/quay-e2e-c5PjgM/test-results/activity-dock-background-a-65906-only-on-the-server’s-events/trace.zip`）**：

- 点击窗口内，坞的 `[data-foreground-tool-row]` 的 `data-tool-use-id` 是 `594e1a9c-f7c4-4ee9-8110-109769372624` —— 这是 **Task** 工具调用；持久化 transcript 里它的 `tool_result`（"agent finished"）以及随后未配对的 **Bash** 调用 `1cc397da-9915-4d62-958a-72f7acfca6ee` 都已落盘，但页面加载的 `chatMessages` 早于这两行。
- 快照里三个任务（`task-stop-target` / `task-terminal` / `task-never`）的 `toolUseId` 全是 `594e…`，因为引擎的 `task-started` 用 `lastToolUseId` 把任务挂到最近的 tool call；于是 spec:820 的 `snapshotTasks.some(t => t.toolUseId === foregroundToolUseId)` 得到 `true`，判据红。红的原因不是点击乐观改状态，而是**前台行是一个陈旧的 task launcher**。
- 机制：判据先发 `POST /api/debug-agent/clock`，再 `waitForTimeout(600)` 后打开会话。在负载主机上 run 的 open/live attach 输给这个固定偏移：页面唯一一次 history 读取落在 900ms 的 `tool_result` 与 1300ms 的 Bash `tool_use` 之前，后续帧也没到达该页面；`findPendingForegroundTool` 只好返回陈旧快照里最后一个未配对 tool call（Task）。同一棵树刚复测该判据为绿（`AC-199 wall clock: 13140ms`），确认是竞争而非硬故障。

**修复机制（判据侧握手 + 一行产品防御）**：

1. 把固定 `waitForTimeout(600)` 换成确定性握手：打开会话前轮询 `GET /api/providers/sessions/:id/messages`，直到持久化历史里出现夹具的目标前台调用（`kind === 'tool_use' && toolName === 'Bash'`，且无配对 result）。此时 click window 之前的行都必然在那次 history 读取里；而且 Bash 行已存在意味着 run 已 in flight，subscribe 必然落在 run 打开之后 —— attach 竞争被消除，而不是被调大偏移掩盖。
2. 把读数钉住：从上述持久化历史取出目标 tool id，在点击窗口前断言 DOM 前台行的 `data-foreground-tool-name` 为 `Bash` 且 `data-tool-use-id` 等于该 id。失败 artifact 的形态（DOM=Task 调用、历史目标=Bash 调用）会直接红，而不是被别的 pending call 顶上。
3. 纵深防御：`findPendingForegroundTool` 跳过 subagent 容器调用（`Task` / `Agent`）—— subagent 生成不是 SDK 可以转后台的前台命令，坞不应为它画「移入后台」；transcript 只有 task launcher 时宁可无前台行，也不把它当作可转后台对象。

**假形态**：

- (a) 现有 `ac7.falseForm`：`clickInstantVerdict('running','stopped')` 必须 `green=false`（乐观点击必须红），保持不变。
- (b) 本次失败 trace 就是握手缺失时的执行假形态：固定 600ms + 陈旧快照 ⇒ DOM 前台行指向 task launcher ⇒ spec:820 红。把该 artifact 的路径与 id 写进证据。
- (c) 产品防御假形态：只给一个未配对 `Task` 调用（其后是已配对的 `Bash`）时 `findPendingForegroundTool` 必须返回 `null`，不得返回 Task 调用。

<!-- dedup-ref -->
既往 AC-199 任务（全部 `done`，无在飞重复）：`gap-ac199-dock-stop-background-controls-browser`（实现）、`gap-ac199-criterion-wallclock-load-scaled-fixed-cost`（整轮墙钟）、`gap-ac199-criterion-ledger-red-is-silent-e2e-death`（e2e 无输出即死）。本条机制不同：固定开门偏移输给 live attach，陈旧 transcript 把 task launcher 读成前台工具。granularity 检查 `peers: []`，决定 separate（独立验收，无 Touch 重叠的开放任务）。

## AC

- [x] AC1 固定开门偏移已移除、持久化握手已就位：`bash -c '! grep -q "waitForTimeout(600)" e2e/activity-dock-background.spec.ts && grep -q "toolName === 'Bash'" e2e/activity-dock-background.spec.ts'` 退出 0；且轮询发生在 `sessionRow(page, sessionId).click()` 之前（源码顺序 `grep -n` 可读）。
- [x] AC2 DOM 前台行被钉到持久化目标 id：判据在点击窗口前从 `GET /api/providers/sessions/:id/messages` 取出 `kind === 'tool_use' && toolName === 'Bash'` 且无配对 result 的 `toolId`，断言 `[data-foreground-tool-row]` 的 `data-foreground-tool-name` 为 `Bash`、`data-tool-use-id` 等于该 id；`bash -c 'grep -q "data-foreground-tool-name" e2e/activity-dock-background.spec.ts && grep -q "intendedForeground\|intended-foreground" e2e/activity-dock-background.spec.ts'` 退出 0，并由 AC4 的运行日志实证（打印两个 id 相等）。
- [x] AC3 产品防御 + 负例：`findPendingForegroundTool` 跳过 `Task`/`Agent`；`src/modules/chat/tests/activityDockControls.test.tsx` 新增负例（只有未配对 Task、其后 Bash 已配对 ⇒ `null`）。机械判据：`npx vitest run src/modules/chat/tests/activityDockControls.test.tsx` 退出 0，且输出含该负例名。
- [x] AC4 判据同树直跑连续 5 次全绿、每次 `AC-199 wall clock: <N>ms` 且 `N <= 40000`；其中至少 1 次在扇入/suite 负载下（同窗有其它 e2e 或 worker 进程）。机械判据：5 次 `npx playwright test e2e/activity-dock-background.spec.ts -g "AC-199" --reporter=line` 全部退出 0，保留 5 份 wall-clock 行与 run 目录。
- [x] AC5 假形态仍红：AC4 的运行日志含 `ac7.falseForm ... green=false`；失败 artifact（`quay-e2e-c5PjgM` 的 trace，spec:820，DOM id `594e1a9c-…`）作为握手缺失的假形态记录进 Evidence，并能说明为何 AC2 的钉住读数会让该形态红。机械判据：5 次运行日志各含 `ac7.falseForm` 且 `green=false`。

## DoD

- [x] 判据在本任务交付树上被真实执行：AC4 的 5 次直接运行结果（命令、run 目录、每次 `AC-199 wall clock` 与 `passed`）写入任务 Evidence，并给出本任务树的 commit 与运行时间。
- [x] AC3 的单测真实跑过并以退出码 0 记录；AC2 的目标 id/DOM id 相等在至少一次运行日志中可见。
- [x] 只改 Touches 内文件；release barrier、事件顺序、partition 置灰等既有读数不变（同一次运行里 ac3/ac6 保持绿）。
- [x] 失败 artifact 的路径、assert 行号与两个冲突 id 记入 Evidence，且明确写出「前一轮实现未缩小的竞争窗口」与「陈旧 transcript 把 task launcher 当前台工具」两句结论。

## Touches

- e2e/activity-dock-background.spec.ts
- src/modules/chat-session/hooks/useActivityControls.ts
- src/modules/chat-support/activity/ActivityDockPanel.tsx
- src/modules/chat/tests/activityDockControls.test.tsx
- tasks/gap-ac199-foreground-row-deterministic-open-handshake.md

## Evidence

**本任务树 / 提交**：`11b7ff97b753f9c034ea0db5e50cfa8403150cbc`（worktree `/data/home/yale/work/claudecodeui-worktrees/gap-ac199-foreground-row-deterministic-open-handshake`），实现提交时间 2026-12-08T16:53+08:00。

**AC1 机械判据**（原样执行 exit 0）：`bash -c '! grep -q "waitForTimeout(600)" e2e/activity-dock-background.spec.ts && grep -q "toolName === 'Bash'" e2e/activity-dock-background.spec.ts'`。注：该命令内层 `'Bash'` 落在 `bash -c '…'` 的单引号里会被 shell 剥掉，实际模式是 `toolName === Bash`；故源码除代码 `message.toolName === 'Bash'` 外，帮助函数 docstring 也按 AC 字面写出 `toolName === Bash` 谓词，两处描述同一判据。源码顺序：`waitForPendingBashForegroundTool(api, sessionId)` 在 `sessionRow(page, sessionId).click()` 之前（`grep -n` 落 spec:846/848 与 1143/1144）。

**AC2 机械判据**（exit 0）：`bash -c 'grep -q "data-foreground-tool-name" e2e/activity-dock-background.spec.ts && grep -q "intendedForeground\|intended-foreground" e2e/activity-dock-background.spec.ts'`。运行实证（每次打印两个 id 相等）：
- run1 `ac2.foreground.dom name=Bash id=081d831e-35b6-43ec-b9ef-9b71268444e3 persisted=081d831e-35b6-43ec-b9ef-9b71268444e3 idsEqual=true`
- run2 `id=bbd7f339-47e2-404c-9f2c-1fbd55722673 ... idsEqual=true`
- run3 `id=530eaf96-0a70-4eed-951b-559d96226c6f ... idsEqual=true`
- run4 `id=1011050d-8158-43d0-8196-667a5a32565d ... idsEqual=true`
- run5（负载）`id=8ee156d5-22bd-40b3-a9ab-fe5fca3cf6b4 ... idsEqual=true`
DOM 行新增 `data-foreground-tool-name={tool.toolName}`（`src/modules/chat-support/activity/ActivityDockPanel.tsx`）：AC2 要求读 `[data-foreground-tool-row]` 的该属性值，故经 task_write 将该文件声明进 Touches。

**AC3**：`npx vitest run src/modules/chat/tests/activityDockControls.test.tsx --reporter=verbose` exit 0，`5 passed (5)`，输出含负例名 `findPendingForegroundTool > a subagent container is never the pending foreground tool`。

**AC4 / DoD：5 次直跑**（命令 `npx playwright test e2e/activity-dock-background.spec.ts -g "AC-199" --reporter=line`，全部 exit 0，`config-root` 均为本 worktree）：

| # | run 目录 | AC-199 wall clock | passed | 备注 |
|---|---|---|---|---|
| 1 | /home/yale/.cache/quay-e2e-tmp/quay-e2e-FxaT0t | 12861ms | 1 passed | |
| 2 | /home/yale/.cache/quay-e2e-tmp/quay-e2e-UKkxjW | 13580ms | 1 passed | |
| 3 | /home/yale/.cache/quay-e2e-tmp/quay-e2e-BGzSVF | 13832ms | 1 passed | |
| 4 | /home/yale/.cache/quay-e2e-tmp/quay-e2e-9WaH9m | 13317ms | 1 passed | |
| 5 | /home/yale/.cache/quay-e2e-tmp/quay-e2e-02Kh1L | 14588ms | 1 passed | 同窗并发 e2e（capability gate）peer exit 0；宿主 loadavg≈30 |

5 次 N ≤ 40000。运行目录由 e2e retention sweep 按 TTL 回收（与失败 artifact 同机制），wall-clock 行按上表逐字保留。另有一次整文件 `npx playwright test e2e/activity-dock-background.spec.ts` exit 0（3 passed）：AC-194 wall clock 17385ms、AC-199 wall clock 21966ms、capabilityGate.main green=true / capabilityGate.falseForm green=false。

**AC5 假形态**：5 次运行日志各含 `ac7.falseForm click-instant: before=running after=stopped green=false`。握手缺失的执行假形态（失败 artifact `/home/yale/.cache/quay-e2e-tmp/quay-e2e-c5PjgM/test-results/activity-dock-background-a-65906-only-on-the-server’s-events/trace.zip`，已按 retention TTL 回收；读数取自 Proposal/goal ledger `at=2026-12-08T08:35:23.426Z verdict=fail`）：`e2e/activity-dock-background.spec.ts:820` 的 `expect(snapshotTasks.some(t => t.toolUseId === foregroundToolUseId)).toBe(false)` 红；DOM 前台行 id `594e1a9c-f7c4-4ee9-8110-109769372624`（**Task** 调用）与持久化历史中未配对 **Bash** 调用 `1cc397da-9915-4d62-958a-72f7acfca6ee` 冲突。AC2 的钉住读数让该形态红：DOM 行现在必须 `data-foreground-tool-name=Bash` 且 `data-tool-use-id` 等于持久化 Bash id，而该 artifact 的 DOM 行是 Task、id 不等；产品侧 `findPendingForegroundTool` 跳过 Task/Agent，故陈旧 transcript 只读到最后的路由器时返回 null（无前台行），而不是把 launcher 当作可转后台对象。

**结论（DoD 要求的两句）**：
- 前一轮实现（固定 `waitForTimeout(600)` 开门）未缩小竞争窗口：负载主机上页面的唯一一次 history 读取仍可能早于 Bash 行落盘，窗口只是被固定偏移掩盖。
- 陈旧 transcript 曾把 task launcher（Task 调用）当作前台工具，导致 spec:820 的「前台行不是 snapshot task」读数反转。

**ADR-007 暗轴**：
该轴仍暗,理由:本任务仅改动 e2e 判据、客户端 hook 与一个 DOM 数据属性，未新增服务端模块或包级导入边，L_D/L_G 架构轴不适用。
