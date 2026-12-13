---
id: gap-ac177-fixture-workspace-dir-missing-hides-project-row
title: AC-177 判据红在夹具项目行永不渲染：AC-177 describe 的 beforeAll 未在 armScenario 前创建
  resident-ui-layout-workspace 目录，d5c2fae0c 起 dirMissing 项目只落在默认折叠的 Temporary
  组（AC-178 已在 8e05bc806 修过同一个坑，未回灌）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-177
---
## Proposal

<!-- dedup-ref --> 机制去重读数（本轮立案实测，不是关键字碰运气）：`grep -rl '^goal_ac: *AC-177' tasks/*.md` → 4 份，全部 `status: done`（`gap-ac177-criterion-anchor-retired-by-dock-consolidation`、`gap-resident-popover-close-reachable-narrow-viewport`、`gap-resident-ui-layout-criterion-bounded-boot-guard`、`gap-debug-agent-session-address-facet`）；`grep -rl 'AC-177' tasks/*.md` 里没有任何 todo/ready/needs-human 的在飞任务。按规则 done 不是重复，是「上一次的修法没兜住」的证据。同机制扫描：最近邻 `8e05bc806`（AC-178 composer 臂）修的是同一文件里的**另一个 test / 另一个 beforeAll**，其任务未声明覆盖 AC-177。`task-granularity-advice` 对 Touches 的读数为 `peers: []`、`mentions: []`，无合并候选。⇒ 本条不是重复。

**来源（本轮直接重跑判据，不读台账尾巴）**：AC-177 已离开 reverify 范围（GOAL-013 已 achieved、不再活）且未声明 `long-term: true`，台账尾部记为 CURRENTLY FALSE；本轮实测证据 `2026-12-13T15:29:53.225Z`，`verdict: fail`，判据逐字 `npx playwright test e2e/resident-ui-layout.spec.ts -g "close is reachable"`，exit 1。失败轮目录 `/home/yale/.cache/quay-e2e-tmp/quay-e2e-wVd5sh`，`test-results/resident-ui-layout-residen-2769e-port-and-closes-the-process/error-context.md` 逐字：

```
Error: the project row for resident-ui-layout-workspace never rendered, so this run's client never came up to a document that stays: the page shows "Cloudpit ... fork-anchor-workspace 1 mobile-layout-workspace 1 ..."; console errors: ...
```

即判据死在有界导航探针的项目行 landing 上，一个 popover 读数都没取到。

**机制（读代码得到，直接可修）**：

- 判据用例在 `e2e/resident-ui-layout.spec.ts:1293` 的 `test('the popover close is reachable ...')`，其 `test.describe('resident ui layout')`（`:1228`）的 `beforeAll`（`:1236`）在 `:1249` 把 workspace 定为 `${fixtureHome}/resident-ui-layout-workspace`，随后在 `:1260` 直接 `sessionId = await armScenario(api, workspace, SCENARIO)`。
- `armScenario`（`:119-133`）只 `POST /api/debug-agent/scenarios`，控制面只把 transcript 写到 `<fixtureHome>/.claude/projects/<encoded>/`，**从不创建 workspace 目录**；`beforeAll` 里也没有任何 `mkdirSync`（全文件 `mkdirSync` 只在 `:1521`，属于 AC-178 的 composer 用例）。
- 服务端在 `/api/projects` 上按 `stat` 判目录存在（`server/modules/projects/services/project-maintenance.service.ts` 的 `readDirectoryExistence` / `projectCensus`），不存在即 `dirMissing: true`。
- 侧栏把 `dirMissing` 归入临时项目（`src/modules/sidebar/projects/SidebarProjectList.tsx:70-76`），而 `TemporaryProjectsGroup` 默认折叠（`defaultExpanded = false`，`:40`；展开才渲染 `<li>` 行），所以 `projectRow(page, 'resident-ui-layout-workspace')` 永远不可见；`navigateBounded` 的 landing 探针耗尽 deadline 后按设计大声抛错——这正是上面那条 error-context。

**因果提交与「上一次为什么没兜住」**：

- `d5c2fae0c feat(cleanup): temporary project group...` 引入默认折叠的 Temporary 组，使「arm 了一个磁盘上不存在的 workspace」从「行仍普通渲染」变成「行被折叠隐藏」。这是红态起点。
- `8e05bc806 test(e2e): create resident-ui-layout fixture workspace before arming (AC-178)` 已经为**同一个文件、同一个 WORKSPACE_DIR** 的 AC-178 composer 用例补了 `mkdirSync(workspace, { recursive: true })` + `existsSync` 机械读数（`:1512-1524`），并在注释里逐字记录了这条坑；但 AC-177 describe 的 `beforeAll` 没有同步补上——修法只回灌了兄弟用例，没有回灌本条。三次 done 的 AC-177 历史任务分别补的是 portal、读数锚和启动守卫，都没有碰夹具目录。⇒ 判据的保证（窄视口关闭按钮可点）仍是本仓意图，不能 supersede；必须让它重新为真。

**修法（把已成立的兄弟修法回灌，不发明新机制）**：

1. 在 AC-177 describe 的 `beforeAll` 里、`workspace` 赋值之后且 `armScenario` 之前，加 `mkdirSync(workspace, { recursive: true })`，并加一行机械读数 `console.log('resident-ui-layout.workspace.exists=' + existsSync(workspace))`，注释逐字说明 `armScenario` 不建目录、`d5c2fae0c` 后 dirMissing 行只出现在默认折叠组。与 `:1512-1524` 的 AC-178 修法逐字对齐。
2. 然后跑完整判据。若在项目行出现后还有后续读数红（例如 session-address 统一 `073b477e8`/`f7f081a0f` 之后的地址 / peerName 断言），在本任务内修到绿，**不得削弱任何一条读数**：窄视口 `hit.isClose=true`、`panel.inPane=false`、`notice.present=false`、`hitInComposer=false`；注入假形态后 `covered.isClose=false` 且 `covered.hit` 含 `data-e2e-falsifier=\"cover\"`；移除后 `uncovered.isClose=true`；1440x900 正控制 `hit.isClose=true`；真实点击后 `host.state.after=closed`、`closeReason.after=user`、`liveHost.after=absent`。
3. 若后续红确实需要改产品源码，先用 `task_write` 把该文件补进 `## Touches` 再动它，避免 anti-drift 判越界。

## AC

- [x] `grep -n 'mkdirSync(workspace, { recursive: true })' e2e/resident-ui-layout.spec.ts` 命中，且其行号小于同一 `beforeAll` 里 AC-177 的 `armScenario` 调用行号（机械比较，不是肉眼判断）。
- [x] `npx playwright test e2e/resident-ui-layout.spec.ts -g "close is reachable"` exit 0，且整次调用 wall clock 仍满足 spec 自己的 `< 55_000` 断言。
- [x] 该次运行 stdout 的窄视口读数逐字包含 `viewport=780x493`、`hit.isClose=true`、`panel.inPane=false`、`notice.present=false`、`hitInComposer=false`。
- [x] 同次运行 stdout 的假形态读数逐字包含 `falsifier.hit.isClose=false`，且 `falsifier.hit.element=` 的取值含 `data-e2e-falsifier=\"cover\"`；移除后 `uncovered.isClose=true`。
- [x] 同次运行 stdout 的正控制读数逐字包含 `viewport=1440x900` 且 `hit.isClose=true`。
- [x] 同次运行 stdout 的关闭回读逐字包含 `host.state.after=closed`、`closeReason.after=user`、`liveHost.after=absent`，且 `close.request=` 为 2xx。
- [x] 机械读数 `resident-ui-layout.workspace.exists=true` 出现在 arm 之前的日志里。

## DoD

- 判据在真浏览器、真服务上端到端通过：真实点击弹层里的关闭按钮后，会话宿主读回 `state=closed`、`closeReason=user`、不再有 live host；窄视口命中、正控制命中、注入假形态必须红并点名注入元素、移除后恢复命中，四条读数全部保留原判据语义，没有一条被放宽或删掉。
- 夹具 workspace 目录在 `armScenario` 之前真实存在于磁盘（`existsSync=true`），这是本次红态的直接机制修复，而不是靠展开 Temporary 组或改选择器绕过。
- 改动只落在 `e2e/resident-ui-layout.spec.ts`（除非后续产品红需要，且已先经 `task_write` 扩 Touches）；判据的失败轮（本轮 `quay-e2e-wVd5sh`）与修复后的通过轮都记录在任务审计段里。
- 任务自身 `tasks/gap-ac177-fixture-workspace-dir-missing-hides-project-row.md` 提交并翻 done，证据为上面判据命令的 exit 0 + 读数 stdout。

## Touches

- e2e/resident-ui-layout.spec.ts
- tasks/gap-ac177-fixture-workspace-dir-missing-hides-project-row.md

## 验证记录

判据（本任务工作树，2026-12-13）：`npx playwright test e2e/resident-ui-layout.spec.ts -g "close is reachable"` → exit 0，`1 passed (15.8s)`；spec 自读 `elapsed=16006ms`（< 55_000）。

- 失败轮（修复前）：`quay-e2e-wVd5sh` 的 `test-results/resident-ui-layout-residen-2769e-port-and-closes-the-process/error-context.md` 逐字 `the project row for resident-ui-layout-workspace never rendered`；该 run 目录下不存在 `resident-ui-layout-workspace/`。
- 通过轮（修复后）：`quay-e2e-DvFVeP`。arm 之前 stdout 逐字 `resident-ui-layout.workspace.exists=true`；窄视口 `viewport=780x493 hit.element=button data-resident-close="true" hit.isClose=true`、`notice.present=false panel.inPane=false`、`hit.inComposer=false`；假形态 `falsifier.hit.element=div data-e2e-falsifier="cover" falsifier.hit.isClose=false`、移除后 `uncovered.isClose=true`；正控制 `viewport=1440x900 hit.element=button data-resident-close="true" hit.isClose=true`；关闭回读 `close.request=200 host.state.after=closed closeReason.after=user liveHost.after=absent`。
- 机械顺序：`mkdirSync(workspace, { recursive: true })` 在 `e2e/resident-ui-layout.spec.ts:1259`，AC-177 `beforeAll` 的 `armScenario(api, workspace, SCENARIO)` 在 `:1272`。

该轴仍暗,理由:仅 e2e 夹具目录修复，无生产架构/循环依赖面变化，L_D/L_G 不适用。
