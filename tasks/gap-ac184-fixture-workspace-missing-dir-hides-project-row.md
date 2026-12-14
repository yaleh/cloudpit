---
id: gap-ac184-fixture-workspace-missing-dir-hides-project-row
title: AC-184 判据红在启动守卫：activity-dock-truthful.spec.ts 未在 armScenario 前 mkdir
  夹具工作区，dirMissing 行落进默认折叠的 TemporaryProjectsGroup ⇒ project row 永不挂载
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-184
---
## Proposal

来源：本轮 gap-filing 的**直接测量**（driver 重跑判据 + 失败运行产物 + 判据文件/服务端/侧栏的静态读数），不是台账尾巴。

**判据物（逐字）**：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-184"`。

**AC 状态**：`goals/AC-184-*.md` 记 `status: achieved`，其 GOAL-014 已离开 reverify scope 且未声明 `long-term: true`；`.quay/gate-events.jsonl` 最近一拍 `2026-12-14T13:08:10.189Z` 为 `goal-cli` **fail**（`acceptance failed (exit 1)`）⇒ 按 CURRENTLY FALSE 立案。

### （1）红不在坞的五条断言上，死在本 describe 的 `beforeAll` 启动守卫

失败运行数据目录 `~/.cache/quay-e2e-tmp/quay-e2e-XltqTC`，`test-results/activity-dock-truthful-act-4a2b3-e-app-socket-is-partitioned/error-context.md` 逐字：

```
Error: the project row for activity-dock-workspace never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.reload: Timeout 438ms exceeded.
Call log:
  - waiting for navigation until "load"
    - navigated to "http://127.0.0.1:30171/"
): the page shows ""; console errors: Warning: validateDOMNesting(...)... at SidebarProjectItem ... at Sidebar ...
```

抛出点是 `e2e/activity-dock-truthful.spec.ts:816` 的 `navigateBounded` 预算耗尽分支。坞的 (i)–(v) 五条读数一条都还没开始读。

### （2）守卫的「重放」这一轮真的跑了 —— 所以不是预算算术缺口

`trace.zip` 的 console 记录逐字（5 跳）：

```
[e2e] client startup: hop 1 (page.goto /) navigated in 2385ms
[e2e] client startup: hop 2 (page.reload /) navigated in 1084ms
[e2e] client startup: hop 3 (page.reload /) navigated in 992ms
[e2e] client startup: hop 4 (page.reload /) navigated in 967ms
[e2e] client startup: hop 5 (page.reload /) begins with 438ms of navigation budget
[e2e] client startup: hop 5 (page.reload) did not finish navigating in 438ms
```

四次重放都执行了，且前四跳都完成导航；**每一跳文档都到了，但 project row 从未挂载**。⇒ `gap-ac184-criterion-startup-guard-cannot-afford-a-replay`（done）修的是另一条缺口（12s 预算排不下重放），其修复在本轮生效（否则不会出现 hop 2–5）；它不是本轮的失败原因。

### （3）机制：夹具工作区目录不存在 ⇒ `dirMissing` ⇒ 行落进默认折叠组

- `e2e/activity-dock-truthful.spec.ts:840` 只算路径：`const workspace = path.join(fixtureHome, 'activity-dock-workspace');`，随后 `:854` 直接 `armScenario(api, workspace)`；文件内 `grep -n "mkdirSync"` = 0 命中。
- `armDebugAgentScenario`（`server/modules/debug-agent/debug-agent.runtime.ts`）只把 transcript 写到 `<DEBUG_AGENT_HOME>/.claude/projects/<encoded>/`，从不创建 `projectPath` 目录。失败运行的 `~/.cache/quay-e2e-tmp/quay-e2e-XltqTC/debug-agent-home/` 下只有 `.claude/`，**没有 `activity-dock-workspace/`**。
- `/api/projects` 的读取面 `server/modules/projects/services/projects-with-sessions-fetch.service.ts:133-145`：`fs.stat(projectPath)` 失败即 `dirMissing=true`（`:347` 回落值也是 `true`）。
- 侧栏 `src/modules/sidebar/projects/SidebarProjectList.tsx:73` 把 `info.dirMissing === true` 判为 temporary；`src/modules/sidebar/projects/TemporaryProjectsGroup.tsx:31-42` 的 `defaultExpanded = false`，只有展开时才渲染 `<li><button>`。⇒ `projectRow(page, 'activity-dock-workspace')` 永远不会 mount，`appears()` 在 20s 内恒 false。

### （4）为什么先前的修复没兜住

- `gap-ac184-criterion-startup-guard-cannot-afford-a-replay`（done）只改了守卫的预算常数，使重放可行；本轮日志证明重放已执行，但它无法让一个被折叠组隐藏的行出现。
- 触发回归的是 `d5c2fae0c`（`2026-12-13 20:50:53 +0800`，`feat(cleanup): temporary project group, ...`）：它把 `dirMissing` 行收进默认折叠的 Temporary 组。同日为 AC-194/AC-199 落地的 `f6ebf3f00`（`fix(e2e): create AC-194/AC-199 fixture workspaces before arming`）只改了 `e2e/activity-dock-background.spec.ts`，未扫到 `e2e/activity-dock-truthful.spec.ts`。
- 此前 `gap-ac184-criterion-red-is-mid-run-hmr-of-live-edited-main-checkout`、`gap-activity-idle-beat-clears-open-turn-anchor` 归因的都是别的红，机制不同。

### 修什么（机制级、最小）

在 `e2e/activity-dock-truthful.spec.ts` 的每个 `armScenario(api, workspace, ...)` **之前**（且在任何 `page.goto('/')` 之前）写 `fs.mkdirSync(workspace, { recursive: true })`；该文件已有 `import fs from 'node:fs'`，无需新依赖。同文件三个 debug-agent describe 都 arm 自己的夹具工作区：`activity-dock-workspace`（AC-184，~:840）、`activity-dock-consolidation-workspace`（~:1483）、`activity-dock-phase-workspace`（~:2045），三处都补。每处打一行 `console.log` 记录 `existsSync(workspace)` 与调用顺序（机械读数，不是断言）。保留既有的命名前置断言（`projectRow(...).toBeVisible()` / `landed after` 日志）。

⛔ 不动坞的 (i)–(v) 断言、⛔ 不动 `dock.wall ≤ 20_000` 的用例体预算、⛔ 不改判据命令、⛔ 不改 `playwright.config.ts`、⛔ 不加 retries/skip/`test.fail`/放宽 timeout。

<!-- dedup-ref --> 机制去重的历史读数（本轮实测）：`grep -lE "TemporaryProjectsGroup|dirMissing|fixture workspace|mkdirSync" tasks/*.md` 命中的同机制任务全部 `status: done` —— `gap-ac175-fixture-workspace-missing-dir-hides-project-row`、`gap-ac177-fixture-workspace-dir-missing-hides-project-row`、`gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac194-fixture-workspace-missing-temporary-group`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group`（各自覆盖别的 spec，均未覆盖 `activity-dock-truthful.spec.ts`）；`task_list` 的 todo/ready 两态在飞扫描均为 0 条。`goal_ac: AC-184` 的历史任务 4 条全部 `done` ⇒ 无在飞认领者，按「done 不是重复」新立一条。

## AC

- [x] AC1 三处夹具工作区都在 `armScenario` 之前建目录，且顺序可机械检：`node -e 'const fs=require("fs");const s=fs.readFileSync("e2e/activity-dock-truthful.spec.ts","utf8");const mk=[...s.matchAll(/mkdirSync\(workspace, \{ recursive: true \}\)/g)].map(m=>m.index);const arm=[...s.matchAll(/armScenario\(api, workspace/g)].map(m=>m.index);if(mk.length!==3||arm.length!==3)process.exit(1);for(let i=0;i<3;i++)if(!(mk[i]<arm[i]))process.exit(1);console.log("mkdir-before-arm ok")'` 退出 0；并把 `grep -n "mkdirSync\|armScenario(api, workspace\|existsSync(workspace)" e2e/activity-dock-truthful.spec.ts` 的逐字行号入档。
- [x] AC2 判据物真跑且连续绿（承重）：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-184"` 连续 ≥3 次全部 `EXIT=0`；每次日志须含 `fixture workspace exists before arming: true` 与 `the project row for activity-dock-workspace landed after`，并登记 `dock.wall` / 整跑墙钟。验证：逐次 `echo $?` + 日志切片。
- [x] AC3 take-fake 必须红（承重）：只把本任务新增的 3 行 `mkdirSync` 注释掉（其余一字不动），同一判据命令以非零退出，且失败文本逐字含 `the project row for activity-dock-workspace never rendered`；登记变异 diff、逐字失败行、`echo $?`；用反向补丁恢复本任务改动（不要用 `git checkout --` 抹掉任务改动）并复跑判据回到 `EXIT=0`。
- [x] AC4 坞的判定面与配置零改动：`git diff -- e2e/activity-dock-truthful.spec.ts | grep -c '^-.*expect('` 为 `0`；`git diff -- playwright.config.ts` 为空；判据命令逐字不变；(i)–(v) 五条读数与 `dock.wall ≤ 20_000` 断言原样；`git diff -- e2e/activity-dock-truthful.spec.ts | grep -cE '^\+.*(retries|\.skip|test\.fail|timeout:)'` 为 `0`。验证：上述命令的逐字输出。
- [x] AC5 同文件另两个 debug-agent describe 也补齐：`grep -c "mkdirSync(workspace, { recursive: true })" e2e/activity-dock-truthful.spec.ts` 为 `3`，且 AC1 的顺序检查覆盖到全部 3 对。验证：AC1 命令 + 行号清单。

## DoD

- 判据物 `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-184"`（逐字不改）在改后的树上**真的跑过**：连续 ≥3 次 `EXIT=0`，且每次逐字含 `fixture workspace exists before arming: true`、`... landed after ...`、`dock.state.before=in-turn`、`dock.state.after=unreachable`、`dock.frozen.samples` 两次相等、`dock.composer.stop.disabled=true`、`dock.wall ≤ 20000` —— 不是复述 `expect` 的文字，不是读台账尾巴。
- 正向控制是承重的：注释掉新增的 3 行 `mkdirSync` 后同一命令非零退出并点名 `the project row for activity-dock-workspace never rendered`；恢复后回到 `EXIT=0`。改前/改后/变异三组读数一并入档，任何人在同一 checkout 可复现。
- 坞的承重面一个字节未动：`expect(` 删除计数为 0、`dock.wall ≤ 20_000` 原样、`playwright.config.ts` 零改动、判据命令零改动、无 retries/skip/放宽 timeout。
- 交付物只落在 `e2e/activity-dock-truthful.spec.ts` 与 `tasks/gap-ac184-fixture-workspace-missing-dir-hides-project-row.md`；⛔ 不以 jsdom/组件层绿替代浏览器层绿；⛔ 不把折叠组默认展开当作修复（那会改产品面，且不是本判据要保证的东西）。

## Touches

- `tasks/gap-ac184-fixture-workspace-missing-dir-hides-project-row.md`（自触）
- `e2e/activity-dock-truthful.spec.ts`（三个 debug-agent describe 的 `beforeAll` 在 `armScenario` 前 mkdir 夹具工作区；坞断言零改动）

## Evidence（2026-12-14，worktree `claudecodeui-worktrees/gap-ac184-fixture-workspace-missing-dir-hides-project-row`，commit 2334ba3cb）

- AC1：`mkdir-before-arm ok`，`EXIT=0`。逐字行号：`848 fs.mkdirSync`、`851 console.log existsSync`、`864 armScenario`；`1499`、`1502`、`1533`；`2069`、`2072`、`2082`。
- AC2：连续 3 次 `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-184"` 全部 `EXIT=0`，整跑墙钟 25s / 24s / 25s；`dock.wall=14513ms / 14514ms / 14516ms`；每次日志均含 `fixture workspace exists before arming: true` 与 `the project row for activity-dock-workspace landed after 3365ms / 3135ms / 3174ms (attempt 1, page.goto)`。
- AC2/DoD 五条读数（三次逐字同形）：`dock.state.before=in-turn`、`dock.state.after=unreachable`、`dock.frozen.samples=["0s","0s"]`（两次相等）、`dock.composer.stop.disabled=true`、`dock.wall` 14513/14514/14516ms（均 ≤ 20000）。
- AC3（take-fake）：变异 diff 只把 3 行改成 `// MUTATION: fs.mkdirSync(workspace, { recursive: true });`（其余零字节改动）；同一判据 `EXIT=1`，日志 `[e2e] fixture workspace exists before arming: false`，逐字失败行 `Error: the project row for activity-dock-workspace never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.reload: Timeout 95ms exceeded.`；用 `patch -R -p1` 反向补丁恢复，`diff -q` 与变异前文件 byte-identical，复跑 `EXIT=0`。
- AC4：`git diff -- e2e/activity-dock-truthful.spec.ts | grep -c '^-.*expect('` = `0`；`git diff -- playwright.config.ts | wc -l` = `0`；`git diff ... | grep -cE '^\+.*(retries|\.skip|test\.fail|timeout:)'` = `0`；判据命令逐字未改。
- AC5：`grep -c "mkdirSync(workspace, { recursive: true })"` = `3`；AC1 顺序检查覆盖全部 3 对。
- ADR-007 dark axis：该轴仍暗,理由:本任务只改 `e2e/activity-dock-truthful.spec.ts` 的三个 `beforeAll`（3 行 mkdir + 3 行 console.log），未新增包、目录或模块间依赖边；architecture-ratchet / import-cycle 读数不变，无 L_D/L_G 独立读数可报。