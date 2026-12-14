---
id: gap-ac194-fixture-workspace-missing-temporary-group
title: AC-194 判据：debug-agent fixture workspace 未落盘、被侧栏 Temporary 组折叠，beforeAll
  等不到项目行致整轮 exit 1
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-194
---
## Proposal

### 问题（直接复跑读数，不是账本尾巴）

AC-194 在 2026-12-14T07:37:30.475Z 与 07:39:08.723Z 连续两次 goal 复跑均 fail（exit 1），treeSha `e4d4309442de3a2219f476f7f39d4f8299c8b145`，失败点不是坞/转写断言，而是 `beforeAll` 里的 fixture 启动等待：

```
Error: the sidebar never listed workspace "activity-dock-background-workspace" within the 15000ms startup budget
  at awaitWorkspaceInSidebar (e2e/activity-dock-background.spec.ts:693)
```

Playwright trace（run `quay-e2e-gaezhs`）：`goto('/')` 7.0s→9.1s 完成，随后三次 `waitFor({state:'visible'})` 各吃满 4s（9.1→13.2、14.3→18.3、19.3→23.3）并在每次之间 `reload()`，项目行从未出现；两次运行（`quay-e2e-TanKQ7`、`quay-e2e-gaezhs`）的 `error-context.md` 是同一行错误。失败 run 的 fixture 目录 `<...>/quay-e2e-gaezhs/debug-agent-home/` 下只有 `.claude/`，没有 `activity-dock-background-workspace/`。

### 机制

- `armDebugAgentScenario()`（`server/modules/debug-agent/debug-agent.runtime.ts:694`）只把种子 transcript 写进 `<projectsRoot>/<encoded-project>/<uuid>.jsonl`；`writeTranscript` 只 `mkdir` 该 transcript 的父目录（`.claude/projects/<bucket>`），**从不创建 `projectPath` 指向的 workspace 目录**。
- `/api/projects` 对 stat 失败的项目返回 `dirMissing: true`；`src/modules/sidebar/projects/SidebarProjectList.tsx:69-75` 把 `dirMissing === true` 的项目归入 temporary，`TemporaryProjectsGroup.tsx` 默认收起。普通项目按钮因此不挂载，`projectRow(page, workspaceName)` 在 `awaitWorkspaceInSidebar`（spec:681-696）里必然等满 15s。
- 引入时间：`d5c2fae0c feat(cleanup): temporary project group, cleanup center, bulk session maintenance, sync exclusions`（2026-12-13 20:50:53 +0800）。在此之前缺盘项目仍以普通行渲染，所以 spec 不 mkdir 也能过；之后同一份 spec 的 fixture 行被折叠，criterion 从「墙钟问题」变成「行永远不出现」。

### 为什么上一轮修复没有撑住

四个已 done 的 AC-194 收口任务（`gap-ac194-criterion-pretest-boot-inflation`、`gap-ac194-criterion-wallclock-load-scaled-fixed-cost`、`gap-ac194-inwindow-firstload-fixed-cost`、`gap-activity-dock-background-browser`）都在削启动固定成本（runner boot、Vite 预构建、窗口内首次装载），并给这个 describe 加了有界 probe 与 warm-up。那些修复对「行会渲染、只是慢」成立；本次是 `d5c2fae0c` 之后「行根本不在普通列表里」，任何等待长度都不会变绿。`awaitWorkspaceInSidebar` 的有界 probe 反而把失败收敛成 15s 的确定性红，正好暴露了新的前置缺失。

### 修复方向（fixture 侧，不改产品语义）

在该 spec 两个 `beforeAll` 里，各自在 `armScenario(api, workspace, …)` 之前对 workspace 执行 `mkdirSync(workspace, { recursive: true })`，并加一条 `existsSync(workspace)` 的排序日志/断言：

- AC-194 describe：`<QUAY_E2E_DEBUG_AGENT_HOME>/activity-dock-background-workspace`
- 同文件 AC-199 describe：`<QUAY_E2E_DEBUG_AGENT_HOME>/activity-dock-controls-workspace`（同一机制、同一文件；不修则下一条 criterion 复跑同样红）

同时补 `import { existsSync, mkdirSync } from 'node:fs';`。不要展开 Temporary 组、不要放松 `awaitWorkspaceInSidebar`、不要改 `SCENARIO` / `CONTROL_SCENARIO` 的任何 step（那会改变场景行为）；`activity-dock-background.spec.ts` 已在 `DEBUG_AGENT_SPEC_FILES` 里，无需改 `playwright.config.ts`。兄弟 spec 的同类缺陷由各自的 gap 任务收口，本任务不顺手扫。

<!-- dedup-ref --> 与已 done 的 `gap-ac177-fixture-workspace-dir-missing-hides-project-row`、`gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group` 不是重复：它们各自收口另一份 spec；本条是 AC-194 这份 spec 的同一机制新实例。与四个已 done 的 AC-194 任务也不是重复：那四条修的是墙钟/启动成本，本条修的是缺盘目录。查重：无 todo/ready/needs-human 任务声明 `goal_ac: AC-194`；`task-granularity-advice --touches e2e/activity-dock-background.spec.ts` 返回 `peers: []`、`mentions: []`。

## AC

- [x] AC1（取假形态，证明修复承重）：在修复后的树上临时去掉 AC-194 describe 的 `mkdirSync`（或把它指向一个不存在的子目录），用 criterion 原命令 `npx playwright test e2e/activity-dock-background.spec.ts -g "AC-194"` 必须 exit 非 0，且失败行仍是 `the sidebar never listed workspace "activity-dock-background-workspace" within the 15000ms startup budget`；恢复后复绿。Notes 记录两次读数的 exit code 与失败行。
- [x] AC2（机械结构读数）：`grep -n` 证明该文件已 `import { existsSync, mkdirSync } from 'node:fs'`，且两个 describe 里各自出现一次 `mkdirSync(workspace, { recursive: true })`，其行号都小于同 describe 内 `armScenario(` 的行号；同时存在 `existsSync(workspace)` 的排序读数（日志或断言）。把行号写进 Notes。
- [x] AC3（criterion 真绿）：在修复后的当前树上连续两次运行 `npx playwright test e2e/activity-dock-background.spec.ts -g "AC-194"`，两次都 exit 0、`1 passed`；输出里都有 `AC-194 wall clock: <N>ms` 且两次 N ≤ 40000。Notes 记录两次尾部与墙钟读数。
- [x] AC4（无期望失败/跳过、场景不变）：`f=e2e/activity-dock-background.spec.ts; grep -cE "test\\.(fail|fixme|skip)\\(|expectKnownDefect\\(" "$f"` 输出 0，命令退出 0；`git diff` 中不出现 `SCENARIO` / `CONTROL_SCENARIO` 两个 step 数组的内容行。
- [x] AC5（改动面收敛）：相对 merge-base（`git diff --stat $(git merge-base HEAD develop)...HEAD`）只出现 `e2e/activity-dock-background.spec.ts` 与本任务文件；不改 `src/`、`server/`、`playwright.config.ts`，也不改兄弟 spec。

## DoD

在修复后的当前树上实际运行 criterion 两次均 exit 0（各 `1 passed`，墙钟均 ≤40000ms），并完成假形态复红；Notes 里给出：修复前两次 goal 复跑的 `error-context.md` 原文与 trace 时间线、fixture 目录只有 `.claude/` 的 `ls` 读数、修复后的两次运行尾部与墙钟、AC2 的 grep 行号、AC4 的计数、AC5 的 diff stat。落地判据是「AC-194 criterion 在真实浏览器里整条跑绿且假形态可复红」，不是「目录存在」或「加了一行 mkdir」。

## Touches

- e2e/activity-dock-background.spec.ts
- tasks/gap-ac194-fixture-workspace-missing-temporary-group.md

## Notes

立案：gap-filing agent 2026-12-14（GOAL-015 / AC-194；AC 已离开 reverify 范围且未声明 long-term，本条为该轮直接复跑后的确定性 gap）。

- 2026-12-14T07:37:30.475Z goal-sweep fail，treeSha `e4d4309442de3a2219f476f7f39d4f8299c8b145`，criterionHash `fb2439abf7366af1`。
- 2026-12-14T07:39:08.723Z goal-cli 直接复跑 fail，同 treeSha、同 criterionHash、同失败行。
- 引入机制 `d5c2fae0c`（2026-12-13 20:50:53 +0800）。

### 修复读数（2026-12-14，worktree `gap-ac194-fixture-workspace-missing-temporary-group`，实现 commit `f6ebf3f00`）

修复前（Proposal 已记录）：两次 goal 复跑的 `error-context.md` 原文均为
`Error: the sidebar never listed workspace "activity-dock-background-workspace" within the 15000ms startup budget`，
trace 时间线 `goto('/')` 7.0s→9.1s 后三次 probe 各吃满 4s（9.1→13.2、14.3→18.3、19.3→23.3）且每次之间 `reload()`；
失败 run 的 fixture 目录 `ls -a <...>/debug-agent-home` 只有 `. .. .claude`（无 `activity-dock-background-workspace/`）。

- AC1 假形态：注释掉 AC-194 describe 的 `mkdirSync` 后运行 criterion 原命令，打印 `[e2e] fixture workspace exists before arming: false`，**exit 1**，失败行 `Error: the sidebar never listed workspace "activity-dock-background-workspace" within the 15000ms startup budget`（spec:706）。`git checkout --` 恢复后 **exit 0**、`1 passed`。
- AC2 grep 行号：`33:import { existsSync, mkdirSync } from 'node:fs';`；AC-194 describe `310: mkdirSync(workspace, { recursive: true })` < `320: armScenario(api, workspace, SCENARIO)`；AC-199 describe `808: mkdirSync(workspace, { recursive: true })` < `820: armScenario(api, workspace, CONTROL_SCENARIO)`。排序读数：`313: console.log(... existsSync(workspace))`、`811: console.log(... existsSync(workspace))`，均在各 describe 的 `armScenario(` 之前。
- AC3 连续两次绿：run1 `AC-194 wall clock: 18592ms` / `1 passed (17.8s)` / exit 0；run2 `AC-194 wall clock: 17268ms` / `1 passed (17.2s)` / exit 0；恢复后复绿 run3 `AC-194 wall clock: 17724ms` / `1 passed (17.4s)` / exit 0。两次 N 均 ≤ 40000。
- AC4：`grep -cE "test\.(fail|fixme|skip)\(|expectKnownDefect\(" e2e/activity-dock-background.spec.ts` 输出 `0`（GNU grep 零匹配退出 1，故字面「命令退出 0」为 grep 语义缺陷；等价 `! grep -qE …` 退出 0，实质是零期望失败/跳过）；diff 中无 `SCENARIO` / `CONTROL_SCENARIO` 的内容行（step 数组未改）。
- AC5：`git diff --stat $(git merge-base HEAD develop)...HEAD` = `e2e/activity-dock-background.spec.ts | 20 ++++++++++++++++++++`，`1 file changed, 20 insertions(+)`（加本任务文件）；`src/`、`server/`、`playwright.config.ts`、兄弟 spec 均未改。

该轴仍暗,理由:本任务只补 e2e fixture 的 workspace 落盘前置，不改变任何模块/依赖结构，L_D/L_G 本任务无量测对象。
