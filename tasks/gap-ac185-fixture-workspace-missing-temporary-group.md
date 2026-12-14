---
id: gap-ac185-fixture-workspace-missing-temporary-group
title: AC-185 判据启动红的机制：debug-agent fixture workspace 目录缺失（armScenario 只写
  transcript）⇒ /api/projects 报 dirMissing:true ⇒ d5c2fae0c 的 Temporary
  折叠组藏起项目行；arming 前 mkdir workspace，AC-185 复绿
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-185
---
## Proposal

### 问题（本轮直接复跑读数，不是台账尾巴）

AC-185 的判据 `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 在 2026-12-14T13:08:53.260Z（treeSha `8d1ee0449b1b618ccd64e2d494fba4da160fa78a`）goal 复跑 exit 1；本回合又直接跑了一次同一棵树，仍是 exit 1。失败点不是坞/草稿/重发断言，而是 `beforeAll` 的启动守卫：

```
Error: the project row for activity-dock-workspace never rendered, so this run's client never came up to a document that stays
  : the page shows "Cloudpit\nStar\n8\nProjects\n..."; console errors: Warning: validateDOMNesting(...)
    at navigateBounded (e2e/activity-dock-truthful.spec.ts:815:13)
    at e2e/activity-dock-truthful.spec.ts:889:5
1 failed
  e2e/activity-dock-truthful.spec.ts:1006:3 › activity dock truthfulness › AC-185 a send the server never takes fails, keeps the draft, and retries without duplicating the user row
```

`error-context.md`：`/home/yale/.cache/quay-e2e-tmp/quay-e2e-jrKdns/test-results/activity-dock-truthful-act-dc3a0-ut-duplicating-the-user-row/error-context.md`。页面上侧栏列出了 `attached-history-start-workspace`、`fork-anchor-workspace`、`session-filter-workspace` 等别的 e2e 项目，唯独没有本轮的 `activity-dock-workspace`。

### 机制：fixture workspace 目录缺失 + Temporary 折叠组

- `beforeAll` 把 workspace 定为 `<QUAY_E2E_DEBUG_AGENT_HOME>/activity-dock-workspace`（`e2e/activity-dock-truthful.spec.ts:840`），随后直接 `armScenario(api, workspace)`（`:854`），**从不创建该目录**。
- debug agent 只 `mkdir` 写入 transcript 的桶（`<home>/.claude/projects/<encoded>/`），**不创建 `projectPath` 本身**；本轮运行目录 `quay-e2e-jrKdns/debug-agent-home/` 下只有 `.claude/`，`ls <...>/debug-agent-home/activity-dock-workspace` 报 `No such file or directory`。
- 故障 run 的 `auth.db` 里该 `projects` 行确实存在（`project_path=.../debug-agent-home/activity-dock-workspace`，`isArchived=0`、`hidden_by_user=0`），但 `/api/projects` 对 stat 失败的项目报 `dirMissing:true`；自 `d5c2fae0c`（2026-12-13 20:50:53 +0800，`feat(cleanup): temporary project group, cleanup center, bulk session maintenance, sync exclusions`）起，`dirMissing === true` 的行只渲染在默认折叠的 `TemporaryProjectsGroup` 内，普通项目按钮不挂载 ⇒ `navigateBounded` 的命名前置在 14s 预算内等不到，整轮在三条产品用例之前结束。
- 同一文件另两个 describe 是同一机制：`activity-dock-consolidation-workspace`（`:1483/1515`，AC-188 describe）与 `activity-dock-phase-workspace`（`:2045/2056`，AC-187 describe）同样在 `armScenario` 前没有 mkdir；AC-187 本轮复跑已红在同一命名启动守卫上。

### 为什么上一轮修复没有撑住

`grep -l '^goal_ac: *AC-185' tasks/*.md` 命中 5 份，status 逐字皆 done（含 `gap-activity-send-unreachable-draft-retry`）。产品侧上一轮把「发送是投递，不是即发即忘」做对了——本回合实测证明产品行为仍然正确：仅补一行 `fs.mkdirSync(workspace, { recursive: true })` 后，AC-185 直接读到 `send.state.afterSend=send-failed`（`send.latency=975ms`）、`draft.beforeSend` 与 `draft.afterSend` 逐字相等、放行后重发被服务端接受（`send.retry.acceptedAfterMs=189ms`）、`transcript.userRows=[1]`、`send.wall=1632ms`，整条 `1 passed`。红不在产品，而在判据的 **fixture 前置**：`d5c2fae0c` 之后「缺盘项目行仍以普通行渲染」这个隐含前提不再成立。只要 sidebar 的分组语义再变一次，缺 mkdir 的 spec 就会再次红，所以修法是让 fixture 自己满足前置，而不是延长等待或重试。

<!-- dedup-ref --> 机制去重（本轮实测）：`grep -l '^goal_ac: *AC-185' tasks/*.md` 命中的 5 份 status 全部 done，在飞（todo/ready/needs-human）认领 AC-185 的为 0；`node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --touches e2e/activity-dock-truthful.spec.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ **separate**。与已 done 的 `gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac175-fixture-workspace-missing-dir-hides-project-row`、`gap-ac194-fixture-workspace-missing-temporary-group`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group` 不是重复：它们各自收口另一份 spec；本条是 `e2e/activity-dock-truthful.spec.ts` 的同一机制新实例，该文件同时托管 AC-184/AC-185/AC-187/AC-188 三组 describe。

### 修复方向（只动 fixture 启动顺序，不改产品语义）

1. `e2e/activity-dock-truthful.spec.ts` 的三个 `beforeAll` 里，各自在 `armScenario(api, workspace, …)` 之前加 `fs.mkdirSync(workspace, { recursive: true });`，并打印 `[e2e] fixture workspace: path=… exists=${fs.existsSync(workspace)}` 作为顺序证据（`node:fs` 已在文件头 import）。
2. 保留 `navigateBounded` 现有的**命名前置**（项目行可见）；不要展开 Temporary 组、不要读 `expandedProjects` 换绿、不要加 `retries`/`repeat-each`/`skip`/`only`/`page.route(`。
3. 不改 `src/**`、`server/**`、`playwright.config.ts`；不改任何产品断言或 `SCENARIO`/`PHASE_SCENARIO` step；本任务只认领 AC-185，AC-184/187/188 的复选框由各自轮次判定，不在本任务勾选。

## AC

- [x] AC1 fixture workspace 在 arming 前存在（机械结构读数）：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/activity-dock-truthful.spec.ts` 命中三处；每一处的行号都小于同 describe 内 `armScenario(api, workspace` 的行号；判据输出含 `[e2e] fixture workspace: path=… exists=true`。把三组行号写进 Notes。
- [x] AC2 判据直跑绿：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 退出 0，输出 `1 passed`，并逐字含 `send.state.afterSend=send-failed`、`transcript.userRows=[1]`；同时 `draft.beforeSend` 与 `draft.afterSend` 两行的值逐字相等，`send.latency=` 的数值 ≤ 5000，`send.wall=` 的数值 ≤ 20000。
- [x] AC3 负控承重（取假形态）：只临时去掉 AC-185 describe 的 `mkdirSync` 行、其余不动，同一命令必须 exit 非 0，且红逐字落在命名启动守卫 `the project row for activity-dock-workspace never rendered`（不是 55s watchdog、不是产品断言）；恢复后同一命令复跑 exit 0、`1 passed`，`git status` 无负控残留。Notes 记录两次读数的 exit code 与失败行。
- [x] AC4 判定面未弱化、范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/activity-dock-truthful.spec.ts` 与本任务文件；`git diff` 新增行里匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0，被删的 `expect(` 产品断言行数为 0；`npm run typecheck` 与 `npm run lint` 均退出 0。

## Notes

- 交付边界（实测，不冒充）：`fs.mkdirSync(workspace, { recursive: true })` 的三处已由兄弟任务 `gap-ac184-fixture-workspace-missing-dir-hides-project-row` 的 `2334ba3cb` 落在 develop，本任务分支的基线里就有这三行。本条实际补的是 AC1 指定的**带路径**顺序证据行 `[e2e] fixture workspace: path=… exists=…`（三处各一行），AC-184 钉住的 `exists before arming:` 行原样保留、未改其形状。
- AC1 行号（`e2e/activity-dock-truthful.spec.ts`）：describe 1 `mkdirSync` 848 < `armScenario(api, workspace)` 868；describe 2 1503 < 1541；describe 3 2077 < `armScenario(api, workspace, PHASE_SCENARIO)` 2094。判据日志逐字含 `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-6g9yaE/debug-agent-home/activity-dock-workspace exists=true`。
- AC2 读数：EXIT=0、`1 passed (11.6s)`；`send.state.afterSend=send-failed`、`send.latency=963ms`、`draft.beforeSend` 与 `draft.afterSend` 两行值逐字相等（`"the draft a send to an unreachable server must not eat"`）、`transcript.userRows=[1]`、`send.wall=1616ms`。
- AC3 读数：只注释掉 AC-185 describe 的 `mkdirSync` 行（其余一字不动）后同一命令 EXIT=1，失败行逐字 `Error: the project row for activity-dock-workspace never rendered, so this run's client never came up to a document that stays`；该轮日志 `[e2e] fixture workspace: … exists=false`，watchdog 已 arm（boot ceiling 120000ms、re-armed 240000ms）但未 fire ⇒ 不是 watchdog 红、不是产品断言红。恢复后复跑 EXIT=0、`1 passed`，`git status --short` 无负控残留（唯一改动即本任务已提交的 spec 行）。
- AC4 读数：`git diff --name-only $(git merge-base develop HEAD)` ⇒ 仅 `e2e/activity-dock-truthful.spec.ts`（本任务文件由 task_write 落在 store 分支）；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` = 0；`git diff | grep -c '^-.*expect('` = 0；`npm run typecheck` EXIT=0、`npm run lint` EXIT=0。
- 归因（与 DoD 要求一致）：这是 **fixture 启动顺序缺陷** —— debug agent 只写 transcript、不创建 `projectPath` ⇒ `/api/projects` 报 `dirMissing:true` ⇒ `d5c2fae0c` 的 Temporary 分组把该行藏进默认折叠组 ⇒ 启动守卫在命名前置上耗尽预算。不是常驻会话产品回归：修复前三条产品断言根本没跑到，修复后逐条通过。本任务没有新增产品代码。
- ADR-007 暗轴（说明，不冒充读数）：本任务只改 e2e 夹具的顺序证据日志，`src/**`/`server/**` 零改动，依赖重复轴与包环轴都不动。

该轴仍暗,理由:fixture-only spec log line, no src/server change so neither duplicate nor package-cycle axis can move

## DoD

判据在真实浏览器 + 真实 webServer + debug-agent 播种的会话里整条跑绿：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-185"` 退出 0、`1 passed`，且 AC-185 的三条产品读数（坞不是回合中且含失败文案、草稿逐字仍在、重发只留一条用户行）来自真实 UI 读数而不是 stub；负控去掉 mkdir 后同一命令确定性变红在命名启动守卫上。完成记录须写明：这是 **fixture 启动顺序缺陷**（debug agent 不创建 `projectPath`，`/api/projects` 因此报 `dirMissing:true`，`d5c2fae0c` 的 Temporary 分组把它藏进折叠组），不是常驻会话产品回归——产品断言在修复前根本没跑到，修复后逐条通过。

⛔ 不得用展开 Temporary 组、加 `retries`/`repeat-each`/`test.skip`/`test.only`/`page.route(`、放宽或删除任何产品断言来换绿；不得改 `src/**`、`server/**`、`playwright.config.ts` 迁就 fixture。若 AC2 在净检出上仍稳定红（即判据在产品面为假），停手上报置 `needs-human`，不得把启动红写成产品绿。

## Touches

- e2e/activity-dock-truthful.spec.ts
- tasks/gap-ac185-fixture-workspace-missing-temporary-group.md
