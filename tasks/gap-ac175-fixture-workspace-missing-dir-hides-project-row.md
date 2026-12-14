---
id: gap-ac175-fixture-workspace-missing-dir-hides-project-row
title: AC-175 判据启动红的机制：fixture workspace 目录缺失（armScenario 只写 transcript）⇒
  /api/projects 报 dirMissing:true ⇒ Temporary 折叠组藏起项目行、navigateBounded 14s
  预算耗尽；spec 在 arming 前 mkdir workspace 并保留命名前置，三条用例逐条复绿
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-175
---
## Proposal

**来源：本轮对判据的直接重跑（不是台账尾巴）。** AC-175 的判据命令逐字为 `npx playwright test e2e/resident-busy-send.spec.ts`。台账尾部 `2026-12-14T08:16:42.885Z` 记 fail；本回合又直接跑了一次同一棵树，**EXIT=1**，两次红落在**同一处启动守卫**，不是产品断言：

```
Error: the project row for resident-busy-send-workspace never rendered, so this run's client never came up to a document that stays
  (the navigation itself failed: page.reload: Timeout 597ms exceeded.)
  : the page shows "Cloudpit\n\nLoading authentication state…"
1 failed
  e2e/resident-busy-send.spec.ts:870:3 › resident busy send › a busy resident session takes the message, and the withdrawal is the process's own act
2 did not run
```

`watchdog-state.json` 记 `fired:false, boot completed at 3974ms` ⇒ 看门狗没开火；红在 `navigateBounded` 的 14s 启动 deadline（`e2e/resident-busy-send.spec.ts:539-573`），三条用例一条都没跑到。

### 机制：fixture workspace 目录从未被创建

- `beforeAll` 把 workspace 定为 `<QUAY_E2E_DEBUG_AGENT_HOME>/resident-busy-send-workspace`（`e2e/resident-busy-send.spec.ts:796`），随后直接 `armScenario(api, workspace, …)`（`:811-813`），**从不创建该目录**。
- `armScenario()` 打 `POST /api/debug-agent/scenarios`；debug agent 只 `fs.mkdirSync(path.dirname(filePath))` 写 transcript 桶（`server/modules/debug-agent/debug-agent.runtime.ts:481,487`），**不创建 `projectPath` 本身**。实测本轮 run 目录里只有 `<home>/.claude/projects/<encoded>/`，没有 `debug-agent-home/resident-busy-send-workspace/`。
- `/api/projects` 对每个项目路径 stat 一次并计算 `dirMissing`（`server/modules/projects/services/projects-with-sessions-fetch.service.ts:306,347`，缺失时默认 `true`）。自 `d5c2fae0c`（2026-12-13，Temporary 项目分组）起，`dirMissing === true` 的行只渲染在 `TemporaryProjectsGroup` 内（`src/modules/sidebar/projects/SidebarProjectList.tsx:69-77`），而该组 `defaultExpanded = false`。
- `projectRow(page, workspaceName)`（`e2e/resident-busy-send.spec.ts:325-326`）按可访问名找项目行按钮；行在折叠组里未挂载 ⇒ `appears()` 8s 探测失败，replay 的 `page.reload` 只分到剩余预算（597ms）并超时 ⇒ 命名启动红。

### 为什么此前的修法没兜住

`grep -l '^goal_ac: *AC-175' tasks/*.md` 命中 11 份，`status` **逐字皆 done**（`gap-claude-resident-busy-send-ui`、`gap-activity-heartbeat-frame-crashes-realtime-merge`、`gap-ac175-criterion-{bounded-boot-guard,anchor-retired-by-dock-consolidation,red-is-uncommitted-composer-wip,red-is-mid-run-hmr-of-live-edited-main-checkout,ledger-red-is-host-boot-death,ledger-red-is-whole-run-watchdog-crossing}`、`gap-ac175-busy-send-criterion-run-budget-not-declared`、`gap-resident-composer-hides-enable-affordance` 等）——按规则 done 不是重复，而是更早修法没兜住的证据。它们修的是整轮预算（55s→240s）、锚点退役、HMR、宿主启动死与 composer 渲染门，**没有一条创建 fixture workspace 目录**；Temporary 分组（`d5c2fae0c`）落地晚于这些任务。同一机制已在兄弟 AC 上收口过：`gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac194-fixture-workspace-missing-temporary-group`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group` 都在各自 `armScenario()` 前 `mkdirSync(workspace, { recursive: true })`，并明确没有顺手改本 spec。

<!-- dedup-ref -->
机制去重（本轮实测）：`grep -l '^goal_ac: *AC-175' tasks/*.md` 命中 11 份全部 done，在飞（todo/ready/needs-human）认领 AC-175 的为 0；合并候选仪器 `node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/task-granularity-advice.js --touches e2e/resident-busy-send.spec.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ **separate**，无合并对象。

### 修法（只动 fixture 启动顺序，不改产品语义）

1. `e2e/resident-busy-send.spec.ts` 的 `beforeAll` 里，在 `workspace = path.join(fixtureHome, 'resident-busy-send-workspace')` 之后、第一次 `armScenario(...)` 之前加 `fs.mkdirSync(workspace, { recursive: true });`，并打印 `[e2e] fixture workspace: path=… exists=${fs.existsSync(workspace)}` 作为顺序证据。
2. 保留 `navigateBounded` 里现有的**命名前置**（项目行可见）——未来分组变化仍以命名原因变红，而不是 55s watchdog；**不要**用「展开 Temporary 组」或读 `expandedProjects` 换绿。
3. `criterion:` 命令、`expect:` 全文、三条用例的所有产品断言（`QueuedMessageCard` / 标注 / 撤回三态 / per-run 正控 / locale 键）逐字不动；不加 `retries` / `repeat-each` / `skip` / `only` / `page.route(`；不改 `src/**`、`server/**`。

## AC

- [x] AC1 fixture workspace 在 arming 前存在：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/resident-busy-send.spec.ts` 命中；其行号小于第一次 `armScenario(api, workspace, …)` 的行号；判据输出含 `[e2e] fixture workspace: path=… exists=true`。
- [x] AC2 判据直跑绿：`npx playwright test e2e/resident-busy-send.spec.ts` 退出 0，输出 `3 passed`，并逐字含 `resident.queuedCard=0`、`resident.row.annotation=Will be handled after this answer finishes`、`ui.withdrawnBeforeEvent=false`、`ui.withdrawnAfterEvent=true`、`row.presentAfter=false`、`turnsAfterWithdraw=0`、`cancelPayloads=1`、`cancelVerdictSource=command_lifecycle`、`afterStarted.withdrawButton=0`、`afterStarted.label=Started processing`、`perRun.queuedCard=1`。
- [x] AC3 负控承重：临时注释掉 `mkdirSync` 行、其余不动，同一命令退出 1，且红逐字落在命名启动守卫（`the project row for resident-busy-send-workspace never rendered` / `dirMissing`），不是 55s watchdog；还原后复跑退出 0，`git status` 无负控残留。
- [x] AC4 判定面未弱化、范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-busy-send.spec.ts` 与本任务文件；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`git diff` 不含任何被删的 `expect(` 产品断言行；`npm run typecheck` 与 `npm run lint` 退出 0。

## DoD

真实落地：判据在干净检出上跑完并由 AC-175 自己的 (1)(2)(3)(4) 四条产品断言决定结果，`.quay/gate-events.jsonl` 的 AC-175 尾部重新是 pass，而不再是 CURRENTLY FALSE。完成记录贴出该 GateEvent 原文（`timestamp` / `treeSha` / `verdict` / `reason`）、AC1 的 grep 行号、AC2 的直跑读数与 wall、AC3 的负控原始输出、AC4 的 diff/typecheck/lint 原文。

完成记录须写明：这是 **fixture 启动顺序缺陷**（debug agent 不创建 `projectPath`，`/api/projects` 因此报 `dirMissing:true`，Temporary 分组把它藏进折叠组），不是常驻会话产品回归——三条产品断言在修复前根本没跑到，修复后逐条通过；Temporary 分组的折叠行为是 `d5c2fae0c` 的有意产品语义，不得改产品去迁就 fixture。

⛔ 不得用展开 Temporary 组、加 `retries`、`repeat-each`、`test.skip`、`test.only`、`page.route(`、放宽/删除任何产品断言来换绿；若 AC2 在净检出上仍稳定红（即判据在产品面为假），停手上报置 `needs-human`，不得把启动红写成产品绿。

## 验证记录

完成记录（2026-12-14）：这是 **fixture 启动顺序缺陷**，不是常驻会话产品回归。debug agent 只创建 transcript 桶、不创建 `projectPath`；`/api/projects` 因此报 `dirMissing:true`，`d5c2fae0c` 的 Temporary 分组又把该行藏进默认折叠组，启动守卫在项目行上耗尽预算，三条产品断言在修复前根本没跑到。修法只在 `beforeAll` 的第一次 `armScenario` 之前创建 workspace，产品语义未动。

- AC1：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/resident-busy-send.spec.ts` ⇒ `807:    fs.mkdirSync(workspace, { recursive: true });`；第一次 `armScenario(api, workspace, …)` 在 `822:`（807 < 822）。判据日志含 `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-CQShBd/debug-agent-home/resident-busy-send-workspace exists=true`。
- AC2：`npx playwright test e2e/resident-busy-send.spec.ts` ⇒ EXIT=0，`3 passed (37.9s)`（spec 内 `elapsed=38371ms`）；逐字含 `resident.queuedCard=0`、`resident.row.annotation=Will be handled after this answer finishes`、`ui.withdrawnBeforeEvent=false`、`ui.withdrawnAfterEvent=true`、`row.presentAfter=false`、`turnsAfterWithdraw=0`、`cancelPayloads=1`、`cancelVerdictSource=command_lifecycle`、`afterStarted.withdrawButton=0`、`afterStarted.label=Started processing`、`perRun.queuedCard=1`（各 1 次）。
- AC3：临时注释 `mkdirSync` 行后同一命令 EXIT=1，红逐字为 `Error: the project row for resident-busy-send-workspace never rendered, so this run's client never came up to a document that stays`，页面上其他 workspace 行都在而本行不在；该轮 `[e2e] fixture workspace: … exists=false`、`watchdog-state.json` 记 `"fired": false`（boot completed at 4070ms）⇒ 不是 55s watchdog。还原后复跑 EXIT=0、`3 passed (36.7s)`、`exists=true`，`git status --short` 为空。
- AC4：`git diff --name-only $(git merge-base develop HEAD)` ⇒ `e2e/resident-busy-send.spec.ts`（任务文件由 task_write 提交）；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 条数 0；`git diff` 中被删的 `expect(` 行数 0；`npm run typecheck` EXIT=0、`npm run lint` EXIT=0。
- GateEvent 原文由 fan-in 在本任务 done 翻转时写入 `.quay/gate-events.jsonl`，此处不预写。

该轴仍暗,理由:本次只改 e2e 启动夹具顺序，未新增 src/server 模块或跨包依赖，架构轴（L_D/L_G）本轮无读数。

## Touches

- e2e/resident-busy-send.spec.ts
- tasks/gap-ac175-fixture-workspace-missing-dir-hides-project-row.md
