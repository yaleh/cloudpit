---
id: gap-ac173-fixture-workspace-missing-temporary-group
title: AC-173 判据启动红的机制：fixture workspace 目录缺失（armScenario 只写 transcript）⇒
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
goal_ac: AC-173
---
## Proposal

**来源：本轮对判据的直接重跑（不是台账尾巴）。** AC-173 的判据命令逐字为 `npx playwright test e2e/resident-running-view.spec.ts`。台账尾部 `2026-12-14T13:07:29.161Z` 记 fail；本回合又直接跑了一次同一棵树 → **EXIT=1**，两次红落在**同一处启动守卫**，不是产品断言：

```
Error: the project row for resident-running-view-workspace never rendered, so this run's client never came up to a document that stays
  (the navigation itself failed: page.reload: Timeout 79ms exceeded.)
  : the page shows ""; console errors: … Warning: validateDOMNesting(...) …
    at navigateBounded (/data/home/yale/work/claudecodeui/e2e/resident-running-view.spec.ts:722:13)
    at /data/home/yale/work/claudecodeui/e2e/resident-running-view.spec.ts:989:5
1 failed
  e2e/resident-running-view.spec.ts:1006:3 › resident running view › the badge and the two groups follow the turns in flight, and a row closes the process it belongs to
2 did not run
```

`watchdog-state.json` 记 `{"armed":true,"fired":false,"ceilingMs":240000,"detail":"boot completed at 3393ms (config-eval-ms=345), re-armed to 240000ms from the run start"}` ⇒ 看门狗没开火；红在 `navigateBounded` 的 14s 启动 deadline（`e2e/resident-running-view.spec.ts:694-729`），三条用例一条都没跑到。

### 机制：fixture workspace 目录从未被创建

- `beforeAll` 把 workspace 定为 `<QUAY_E2E_DEBUG_AGENT_HOME>/resident-running-view-workspace`（`e2e/resident-running-view.spec.ts:922`），随后直接 `armScenario(api, workspace, …)`（`:935-939`），**从不创建该目录**。
- `armScenario()` 打 `POST /api/debug-agent/scenarios`；debug agent 只 `fs.mkdirSync(path.dirname(filePath))` 写 transcript 桶（`server/modules/debug-agent/debug-agent.runtime.ts:481,487`），**不创建 `projectPath` 本身**。实测本轮 run 目录里只有 `<home>/.claude/projects/<encoded>/`，没有 `debug-agent-home/resident-running-view-workspace/`（`test -d` → MISSING）。
- `/api/projects` 对每个项目路径 stat 一次并计算 `dirMissing`（`server/modules/projects/services/projects-with-sessions-fetch.service.ts:306,347`）。本轮 trace 的 `/api/projects` 响应里该行逐字 `"dirMissing":true`，其余 20 行 `false`。
- 自 `d5c2fae0c`（2026-12-13，Temporary 项目分组）起，`dirMissing === true` 的行只渲染在 `TemporaryProjectsGroup` 内（`src/modules/sidebar/projects/SidebarProjectList.tsx:69-77`），而该组 `defaultExpanded = false`（`src/modules/sidebar/projects/TemporaryProjectsGroup.tsx:41-43`）。
- `projectRow(page, workspaceName)`（`e2e/resident-running-view.spec.ts:497-500`）按可访问名找项目行按钮；行在折叠组里未挂载 ⇒ `appears()` 8s 探测失败，replay 的 `page.reload` 只分到剩余预算（79ms）并超时 ⇒ 命名启动红。

### 为什么此前的修法没兜住

`grep -l '^goal_ac: *AC-173' tasks/*.md` 命中 8 份，`status` **逐字皆 done**（`gap-ac173-badge-source-mismatch-after-dock-consolidation`、`gap-ac173-beforeall-hook-keeps-global-60s-wall`、`gap-ac173-criterion-boot-crossing-unattributable`、`gap-ac173-criterion-run-ceiling-load-headroom`、`gap-ac173-ledger-red-is-boot-ceiling-crossed`、`gap-ac173-ledger-red-is-uncommitted-composer-wip`、`gap-claude-resident-running-view`、`gap-resident-running-view-criterion-bounded-boot-guard`）——按规则 done 不是重复，而是更早修法没兜住的证据。最近一条 `badge-source-mismatch` 修的是徽标/Running 组的读数源接缝，本 spec 当时连续 5 次全绿；但 Temporary 分组（`d5c2fae0c`，2026-12-13）落地晚于这些任务，而本 spec 从未 `mkdir` workspace。同一机制已在兄弟 AC 上收口过：`gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac194-fixture-workspace-missing-temporary-group`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group`、`gap-ac175-fixture-workspace-missing-dir-hides-project-row` 都在各自 `armScenario()` 前 `mkdirSync(workspace, { recursive: true })`，并明确没有顺手改本 spec。

<!-- dedup-ref -->
机制去重（本轮实测）：`grep -l '^goal_ac: *AC-173' tasks/*.md` 命中 8 份全部 done，在飞（todo/ready/needs-human）认领 AC-173 的为 0；合并候选仪器 `node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --touches e2e/resident-running-view.spec.ts --touches tasks/gap-ac173-fixture-workspace-missing-temporary-group.md --json` ⇒ `peers: []`、`mentions: []` ⇒ **separate**，无合并对象。

### 修法（只动 fixture 启动顺序，不改产品语义）

1. `e2e/resident-running-view.spec.ts` 的 `beforeAll` 里，在 `workspace = path.join(fixtureHome, 'resident-running-view-workspace')` 之后、第一次 `armScenario(...)` 之前加 `fs.mkdirSync(workspace, { recursive: true })`（`fs` 已在 `:36` 默认导入），并打印 `[e2e] fixture workspace: path=… exists=${fs.existsSync(workspace)}` 作为顺序证据。
2. 保留 `navigateBounded` 里现有的**命名前置**（项目行可见）——未来分组变化仍以命名原因变红，而不是 55s watchdog；**不要**用「展开 Temporary 组」或读 `expandedProjects` 换绿。
3. `criterion:` 命令、`expect:` 全文、三条用例的所有产品断言（徽标 1 / 两组 1 与 2 / 关闭后宿主关闭且移出 / 假形态 3 必须红）逐字不动；不加 `retries` / `repeat-each` / `skip` / `only` / `page.route(`；不改 `src/**`、`server/**`。

## Plan

1. 复跑确认红形态：`npx playwright test e2e/resident-running-view.spec.ts` 退出 1、失败逐字同 Proposal（本轮已完成：EXIT=1、`navigateBounded` 14s 启动 deadline、workspace MISSING、`dirMissing:true`）。
2. 在第一次 `armScenario` 前加 `fs.mkdirSync(workspace, { recursive: true })` 与 `exists` 顺序 print。
3. 重跑判据 → 退出 0、`3 passed`，逐条登记产品读数（`badge.reading` / `hosts.running` / `group.*.count` / `close.request`）。
4. 负控承重：临时注释掉 `mkdirSync` 行、其余不动，同一命令必红且红落在命名启动守卫（`the project row for resident-running-view-workspace never rendered` / `dirMissing:true`），不是 55s watchdog；还原后复绿。
5. 契约面：`npm run typecheck` / `npm run lint` 退出 0；`npx playwright test --list` 收集总数与改动前逐字相同；`git diff --stat` 与 Touches 对齐。

## AC

- [x] AC1 fixture workspace 在 arming 前存在：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/resident-running-view.spec.ts` 命中；其行号小于第一次 `armScenario(api, workspace, …)` 的行号；判据输出含 `[e2e] fixture workspace: path=… exists=true`。
- [x] AC2 判据直跑绿：`npx playwright test e2e/resident-running-view.spec.ts` 退出 0，输出 `3 passed`，并逐字含 `hosts.running=1`、`badge.reading=1`、`group.running.count=1`、`group.residentIdle.count=2`、`close.request=200`。
- [x] AC3 负控承重：临时注释掉 `mkdirSync` 行、其余不动，同一命令退出 1，且红逐字落在命名启动守卫（`the project row for resident-running-view-workspace never rendered` / `dirMissing`），不是 55s watchdog；还原后复跑退出 0，`git status` 无负控残留。
- [x] AC4 假形态臂仍红（承重）：临时把徽标改为计入空闲常驻（`src/modules/sidebar/hooks/useSidebarController.ts` 的 `runningSessionsCount` 改为 live 宿主 binding 数），判据退出非 0 且红落在徽标读数承重断言（`Received: 3` / `the badge counts the sessions with a turn in flight`）；还原后复绿，`git status` 无残留。
- [x] AC5 判定面未弱化、范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-running-view.spec.ts` 与本任务文件；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`git diff` 不含任何被删的 `expect(` 产品断言行；`npm run typecheck` 与 `npm run lint` 退出 0；`npx playwright test --list` 总数与改动前逐字相同。

## DoD

真实落地：判据在干净检出上跑完并由 AC-173 自己的产品断言（徽标只计正在运行的会话读 1、两组各列对应会话、关闭按钮关闭宿主并移出、假形态读数 3 必须红）决定结果，`.quay/gate-events.jsonl` 的 AC-173 尾部重新是 pass，而不再是 CURRENTLY FALSE。完成记录贴出该 GateEvent 原文（`timestamp` / `treeSha` / `verdict` / `reason`）、AC1 的 grep 行号、AC2 的直跑读数与 wall、AC3/AC4 的负控原始输出、AC5 的 diff/typecheck/lint 原文。判据在真浏览器里跑：真服务、真 `GET /api/projects` 与 `GET /api/session-hosts`、debug-agent 场景驱动，不拉起真 claude；单文件判据自行结束（打印墙钟），不是被看门狗或 60s 闸门外部击杀。

## Touches

- e2e/resident-running-view.spec.ts
- tasks/gap-ac173-fixture-workspace-missing-temporary-group.md（自触）

## ADR-007

该轴仍暗,理由:e2e spec 的 fixture 启动顺序修复，不改 src/server 的 import 或包关系，L_D/L_G 无读数变化
