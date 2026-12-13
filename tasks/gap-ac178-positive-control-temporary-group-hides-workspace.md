---
id: gap-ac178-positive-control-temporary-group-hides-workspace
title: AC-178 正控制红：Temporary 项目分组（d5c2fae0c）把缺失目录的 fixture workspace 藏进折叠组，New
  Session 按钮不渲染——fixture 创建 workspace 目录并让正控制以命名原因失败
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-178
---
## Proposal

<!-- dedup-ref --> 机制去重（本轮立案实测）：`grep -l '^goal_ac: *AC-178' tasks/*.md` 命中 5 份，全部 `status: done`（`gap-resident-composer-hides-enable-affordance`、`gap-resident-composer-switch-removed-intent-new-session-only`、`gap-ac178-criterion-anchor-retired-by-dock-consolidation`、`gap-ac178-criterion-ledger-red-is-merge-race`、`gap-ac178-new-session-switch-gate-drops-nonmatrix-provider`）；在飞（todo/ready/needs-human）且 `goal_ac: AC-178` 的为 0 ⇒ 本条不是重复，done 只说明上一次修法没兜住。同机制已由兄弟任务在别的 spec 收口：done 的 `gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`（三份 voice spec）与 `gap-ac356-replay-fixture-missing-dir-temporary-group`（segmented-replay spec）都在各自 `armScenario()` 前 `mkdirSync(workspacePath, { recursive: true })`，并明确没有顺手改本 spec。`task-granularity-advice.js --touches e2e/resident-ui-layout.spec.ts` → `peers: []`（测试文件被排除重叠判定），独立立案。

**本轮直接重跑判据（不是台账尾巴）**：`npx playwright test e2e/resident-ui-layout.spec.ts -g "composer has no resident switch"` → **EXIT=1**，watchdog 在 55005ms 杀进程（stage `browser-launch-or-cases`，boot 4442ms）。挂起前已打印的产品读数：

```
resident.session=aab2e408-…
session.lifecycle_mode=resident
resident.composer.switch.count=0
resident.page.switch.count=0
per-run.session=a9491121-…
session.lifecycle_mode=per-run
per-run.composer.switch.count=0
per-run.page.switch.count=0
```

两条「已有会话 composer 内无开关」的零读数**都通过**；红在正控制（新会话空状态 count=1）。

**Trace 证据**：最后一条 action 是 `click` on `internal:role=button[name="New Session"i] >> nth=0`（startTime=12693ms），从未 resolve；failure snapshot 侧栏只有折叠的 `Temporary 1 · 1 missing on disk`，DOM 里没有 `resident-ui-layout-workspace` 项目行。

**根因（机制）**：`e2e/resident-ui-layout.spec.ts:1511` 把 workspace 设为 `path.join(process.env.QUAY_E2E_DEBUG_AGENT_HOME, 'resident-ui-layout-workspace')`，但从不创建该目录；`armScenario()`（`POST /api/debug-agent/scenarios`）只把 transcript 写进 `<fixtureHome>/.claude/projects/<encoded>/`。`server/modules/projects/services/projects-with-sessions-fetch.service.ts` 对每个项目路径 stat 一次并计算 `dirMissing`；新落地的 Temporary 分组（`d5c2fae0c`，2026-12-13 12:50:53 UTC）把 `dirMissing === true` 的项目放进 `TemporaryProjectsGroup`，该组 `defaultExpanded = false` 且不读 `expandedProjects`。于是选中的 workspace 行不渲染，侧栏 "New Session" 按钮（只在展开的项目行下由 `SidebarProjectSessions` 渲染）永不挂载，`.click()` 一直等到 55s watchdog。回归落地于上一次绿（2026-12-12T17:11:56Z）之后、今天两次红（14:51:38Z / 14:54:24Z）之前。

**为什么此前的修法没兜住**：`gap-resident-composer-hides-enable-affordance` / `gap-resident-composer-switch-removed-intent-new-session-only` 让产品渲染门正确；`gap-ac178-new-session-switch-gate-drops-nonmatrix-provider` 修的是 capability 门；`gap-ac178-criterion-anchor-retired-by-dock-consolidation` 重锚了 mode-arrived 信号。它们都不创建 fixture workspace 目录，且全部早于 Temporary 分组。产品保证（已有会话无开关）仍成立——两条计数腿都读到 0——所以这是正控制的仪器路径，不是 composer 回归。

**要做的事（fixture 侧，不改产品语义）**：
1. 在 `e2e/resident-ui-layout.spec.ts` 的 `composer has no resident switch` 用例里，于 `armScenario()` 之前对 `workspace` 执行 `fs.mkdirSync(workspace, { recursive: true })`，并断言/打印 `existsSync(workspace)` 作为顺序证据，使 `dirMissing === false`、行回到普通项目列表，选中项目时 `useSidebarProjectsConcern` 的 auto-expand effect 会展开它。
2. 正控制点击前先等项目行可见（`projectRow(page, 'resident-ui-layout-workspace')` 或对 `New Session` 按钮的命名断言），让未来的分组变化以命名原因变红，而不是 55s watchdog 挂起。不要用「展开 Temporary 组」换绿。
3. 保持两条 count=0 与正控制 count=1 断言不变；重跑判据 exit 0。

## AC

- [x] `npx playwright test e2e/resident-ui-layout.spec.ts -g "composer has no resident switch"` 退出 0，日志含 `resident.composer.switch.count=0`、`per-run.composer.switch.count=0`、`empty.page.switch.count=1`，且 `elapsed=` < 55000。
- [x] spec 在 arming 前创建 workspace 目录：`grep -nE "mkdirSync\(.*(workspace|WORKSPACE_DIR)" e2e/resident-ui-layout.spec.ts` 有创建调用，且运行期 `<QUAY_E2E_DEBUG_AGENT_HOME>/resident-ui-layout-workspace` 存在（项目不再是 missing-on-disk）。
- [x] 正控制以命名断言等待导航前置：`grep -n "New Session" e2e/resident-ui-layout.spec.ts` 可见点击前对项目行/按钮的可见性断言（未来分组变化时红在该断言，而不是 watchdog）。

## DoD

- [x] 判据命令在干净检出上退出 0，并记录 treeSha 与三条计数读数。
- [x] 两条既有会话零读数仍通过（resident 与 per-run composer 内 count=0），正控制仍为 count=1。
- [x] 回归自检：临时去掉 workspace 目录创建后重跑，红必须落在命名前置断言上并记录该红消息，证明正控制不是空转。
- [x] 只改 e2e fixture 与任务文件；提交后与 develop 合入再复跑一次判据。

## Evidence

- 合并 develop（`89268a024`）后的 worktree treeSha：`40fbd703689d47caf96d977de6e63f41a95b3bdd`。
- 判据命令（合并后复跑）：`npx playwright test e2e/resident-ui-layout.spec.ts -g "composer has no resident switch"` → EXIT=0，`1 passed (13.7s)`，`elapsed=13971ms`。
- 该次运行的读数：`empty.positive-control.workspace.exists=true`、`resident.composer.switch.count=0`、`resident.page.switch.count=0`、`per-run.composer.switch.count=0`、`per-run.page.switch.count=0`、`empty.page.switch.count=1`。
- 修复前同命令红形：EXIT=1，watchdog 在 ~55005ms 于 `New Session` 的 `.click()` 内杀进程，`elapsed=` 从未打印。
- 回归自检（临时注释掉 `mkdirSync`）：`empty.positive-control.workspace.exists=false`，红落在命名前置断言：
  `Error: the fixture project resident-ui-layout-workspace must be an ordinary project row, not a missing-on-disk one hidden in the collapsed Temporary group`
  （`expect(locator).toBeVisible() failed`，timeout 30000ms）——不是 55s watchdog。

## ADR-007

该轴仍暗,理由:本任务只改 e2e fixture 与任务文件，不承载架构暗轴读数。

## Touches

- e2e/resident-ui-layout.spec.ts
- tasks/gap-ac178-positive-control-temporary-group-hides-workspace.md
