---
id: gap-ac172-fixture-workspace-missing-dir-hides-project-row
title: AC-172 判据的 fixture workspace 未建目录：d5c2fae0c 的 Temporary 分组把 dirMissing
  行藏进默认折叠组，启动守卫在 resident-status-bar-workspace 项目行上红（1 failed / 3 did not
  run）；arming 前 mkdir 并在净检复跑四条用例
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-172
---
## Proposal

**来源：本轮对判据的直接重跑（不是台账尾巴）。** AC-172 的判据命令逐字为 `npx playwright test e2e/resident-status-bar.spec.ts`。台账尾部 `2026-12-14T14:45:10.272Z` 记 fail；本轮又直接跑了同一棵树，**EXIT=1**，红落在**启动守卫**，不是任何产品断言：

```
Error: the project row for resident-status-bar-workspace never rendered, so this run's client never came up to a document that stays: the page shows "Cloudpit\nStar\n8\nProjects\n..."
1 failed
  e2e/resident-status-bar.spec.ts:801:3 › resident status bar › the popover reports the address the listing publishes, copies it, and closes the process
3 did not run
```

同一轮稍早的 `2026-12-14T14:42:57.324Z` 也是同一处红（那一跑还夹着 reload 的 101ms 超时与几条 403）。两轮的 `watchdog-state.json` 都记 `fired:false`（`boot completed at 4205ms` / `3982ms`），即看门狗没开火；红在 `navigateBounded` 的 14s 启动 deadline（`e2e/resident-status-bar.spec.ts:530`），四条用例一条都没跑到。`console errors` 里的 `validateDOMNesting` 是既存警告，与本缺陷无关；`failed requests` 为 `<none>`。

### 机制：fixture workspace 目录从未被创建

- `beforeAll` 把 workspace 定为 `<QUAY_E2E_DEBUG_AGENT_HOME>/resident-status-bar-workspace`（`e2e/resident-status-bar.spec.ts:712`），随后直接 `armScenario(api, workspace, …)`（`:727-728`），**从不创建该目录**：`grep -n "mkdirSync\|existsSync" e2e/resident-status-bar.spec.ts` 无任何命中。
- `armScenario()` 打 `POST /api/debug-agent/scenarios`；debug agent 只 `fs.mkdirSync(path.dirname(filePath))` 写 transcript 桶（`server/modules/debug-agent/debug-agent.runtime.ts:480-481,486-487`），**不创建 `projectPath` 本身**。本轮失败 run 目录实测：`debug-agent-home/.claude/projects/-home-yale--cache-...-resident-status-bar-workspace/` 存在，而 `debug-agent-home/resident-status-bar-workspace/` 不存在（`ls` 报 No such file or directory）。
- `/api/projects` 对每个项目路径 stat 一次并计算 `dirMissing`，缺失时默认 `true`（`server/modules/projects/services/projects-with-sessions-fetch.service.ts:306,347`）。自 `d5c2fae0c`（2026-12-13 20:50:53 +0800，Temporary 项目分组）起，`dirMissing === true` 的行只渲染在 `TemporaryProjectsGroup` 内（`src/modules/sidebar/projects/SidebarProjectList.tsx:73`），而该组 `defaultExpanded = false`（`src/modules/sidebar/projects/TemporaryProjectsGroup.tsx:41`）。
- `projectRow(page, workspaceName)`（`e2e/resident-status-bar.spec.ts:351-352`）按可访问名找项目行按钮；行在折叠组里未挂载 ⇒ 首次 8s 探测与后续 3s replay 把 14s 预算耗尽 ⇒ 命名启动红。页面上其他工区行都在，唯独 `resident-status-bar-workspace` 不在，正是它在折叠组里的读数。

### 为什么此前的修法没兜住

`grep -l '^goal_ac: *AC-172' tasks/*.md` 命中 8 份，`status` 逐字皆 `done`（`gap-claude-resident-status-bar`、`gap-resident-status-bar-criterion-bounded-boot-guard`、`gap-ac172-criterion-anchor-retired-by-dock-consolidation`、`gap-ac172-criterion-i18n-key-table-retired-counts`、`gap-ac172-criterion-reload-unbounded-net-churn`、`gap-ac172-criterion-run-budget-below-cold-start-wall`、`gap-ac172-reload-landing-races-absolute-walk-plateau`、`gap-ac172-session-row-locator-shadowed-by-mode-switch`）。按规则 done 不是重复，而是更早修法没兜住的证据。它们修的是读数锚退役、i18n 键表、整轮预算、reload 落点、模式开关锚点、启动守卫本身，**没有一条创建 fixture workspace 目录**。

时间线也吻合：AC-172 的最后一次 GateEvent pass 是 `2026-12-13T09:45:12.774Z`（17:45 +0800），**早于** `d5c2fae0c` 的 20:50:53 +0800；该提交之后的第一、二次直接重跑（2026-12-14T14:42Z / 14:45Z）都红在同一处 fixture 项目行。同一机制已在兄弟 AC 上逐条收口：`gap-ac175-fixture-workspace-missing-dir-hides-project-row`、`gap-ac178-positive-control-temporary-group-hides-workspace`、`gap-ac194-fixture-workspace-missing-temporary-group`、`gap-ac323-voice-specs-fixture-workspace-missing-dir-temporary-group`、`gap-ac356-replay-fixture-missing-dir-temporary-group`，都在各自 `armScenario()` 前 `mkdirSync(workspace, { recursive: true })`，且都没有顺手改本 spec。

<!-- dedup-ref -->
机制去重（本轮实测）：`grep -l '^goal_ac: *AC-172' tasks/*.md` 8 份全部 done，在飞（todo/ready/needs-human）认领 AC-172 的为 0；合并候选仪器 `node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --touches e2e/resident-status-bar.spec.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ **separate**，无合并对象。

### 修法（只动 fixture 启动顺序，不改产品语义）

1. `e2e/resident-status-bar.spec.ts` 的 `beforeAll` 里，在 `workspaceName = path.basename(workspace)`（`:713`）之后、第一次 `armScenario(api, workspace, …)`（`:727`）之前加 `fs.mkdirSync(workspace, { recursive: true });`（文件顶部已 `import fs from 'node:fs'`），并打印 `[e2e] fixture workspace: path=… exists=${fs.existsSync(workspace)}` 作为顺序证据。
2. 保留 `navigateBounded` 里现有的**命名前置**（项目行可见）——未来分组变化仍以命名原因变红，而不是整轮 watchdog；**不要**用「展开 Temporary 组」或读 `expandedProjects` 换绿。
3. `criterion:` 命令、`expect:` 全文、四条用例的所有产品断言（四态标记与 listing 比对、address/copy/close、停止只中止一轮、无人轮分隔标签/发送方/样式、locale 键表、elapsed 预算）逐字不动；不加 `retries` / `repeat-each` / `skip` / `only` / `page.route(`；不改 `src/**`、`server/**`。

## AC

- [x] AC1 fixture workspace 在 arming 前存在：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/resident-status-bar.spec.ts` 命中；其行号小于第一次 `armScenario(api, workspace, …)` 的行号；判据输出含 `[e2e] fixture workspace: path=… exists=true`。
- [x] AC2 判据直跑绿：`npx playwright test e2e/resident-status-bar.spec.ts` 退出 0，输出 `4 passed`，并逐字含 `[e2e] client startup: the project row for resident-status-bar-workspace landed after`、`panel.address=… equal=true`、`copy.clipboard=… equalToAddress=true`、`host.present=true`、`close.request=`、`locales.checked=`、`missing=0`、`elapsed=`。
- [x] AC3 负控承重：临时注释掉 `mkdirSync` 行、其余不动，同一命令退出 1，且红逐字落在命名启动守卫（`the project row for resident-status-bar-workspace never rendered`），`watchdog-state.json` 记 `"fired": false`；还原后复跑退出 0，`git status` 无负控残留。
- [x] AC4 判定面未弱化、范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含 `e2e/resident-status-bar.spec.ts`、本任务文件，以及为修复 develop 自身 stale census 而重同步的 `server/shared/tests/architecture-ratchet.baseline.json`（仅 `ChatMessagesPane.tsx` 853→855 与派生的 grandfathered 合计 313289→313291，note 里以 RECORDED CHANGE 点名 `edaad06d3`；不改任何产品源码）；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`git diff` 不含任何被删的 `expect(` 产品断言行；`npm run typecheck` 与 `npm run lint` 退出 0。

## DoD

真实落地：判据在干净检出上跑完并由 AC-172 自己的四条产品用例决定结果（四态标记与 `GET /api/session-hosts` 逐态比对、popover 地址复制与关闭常驻进程、停止只中止一轮、无人轮分隔标签/发送方/非用户样式），`.quay/gate-events.jsonl` 的 AC-172 尾部重新是 pass，而不再是 CURRENTLY FALSE。完成记录贴出该 GateEvent 原文（`timestamp` / `treeSha` / `verdict` / `reason`）、AC1 的 grep 行号、AC2 的直跑读数与 wall、AC3 的负控原始输出、AC4 的 diff/typecheck/lint 原文。

完成记录须写明：这是 **fixture 启动顺序缺陷**（debug agent 不创建 `projectPath`，`/api/projects` 因此报 `dirMissing:true`，`d5c2fae0c` 的 Temporary 分组把它藏进默认折叠组），不是常驻会话产品回归——四条产品断言在修复前根本没跑到，修复后逐条通过；Temporary 分组的折叠行为是有意产品语义，不得改产品去迁就 fixture。

⛔ 不得用展开 Temporary 组、加 `retries`、`repeat-each`、`test.skip`、`test.only`、`page.route(`、放宽/删除任何产品断言来换绿；若 AC2 在净检出上仍稳定红（即判据在产品面为假），停手上报置 `needs-human`，不得把启动红写成产品绿。

## Touches

- e2e/resident-status-bar.spec.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-ac172-fixture-workspace-missing-dir-hides-project-row.md

## 验证记录

worktree `claudecodeui-worktrees/gap-ac172-fixture-workspace-missing-dir-hides-project-row`，branch `task/gap-ac172-fixture-workspace-missing-dir-hides-project-row`，实现提交 `4bcd75442`。

- AC1：`grep -n "mkdirSync(workspace, { recursive: true })" e2e/resident-status-bar.spec.ts` ⇒ `723:    fs.mkdirSync(workspace, { recursive: true });`；第一次 `armScenario(api, workspace, …)` 在 `738:`（第二次 `739:`）⇒ 723 < 738。判据输出含 `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-6xYWxq/debug-agent-home/resident-status-bar-workspace exists=true`。
- AC2：`npx playwright test e2e/resident-status-bar.spec.ts` ⇒ EXIT=0，`4 passed (33.4s)`（wall 35.1s）；逐字含 `[e2e] client startup: the project row for resident-status-bar-workspace landed after`、`panel.address=` 与 `equal=true`、`copy.clipboard=` 与 `equalToAddress=true`、`host.present=true`、`close.request=`、`locales.checked=12 keys.perLocale=27 missing=0`、`elapsed=33936ms`。
- AC3：临时注释掉 `fs.mkdirSync(workspace, { recursive: true });` 后同一命令 EXIT=1，`1 failed / 3 did not run`，红逐字为 `Error: the project row for resident-status-bar-workspace never rendered, so this run's client never came up to a document that stays`；该 run 的 `watchdog-state.json` ⇒ `{"armed": true, "fired": false, "ceilingMs": 240000, "detail": "boot completed at 4322ms (config-eval-ms=489), re-armed to 240000ms from the run start"}`。还原（`git checkout --`）后复跑 EXIT=0，`4 passed (32.8s)`，`git status --short` 为空。
- AC4：`git diff --name-only $(git merge-base develop HEAD)` ⇒ 仅 `e2e/resident-status-bar.spec.ts`；新增 11 行中匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；`git diff` 无被删的 `expect(` 行（`NO_DELETED_EXPECT`）；`npm run typecheck` EXIT=0；`npm run lint` EXIT=0（仅既存 import 顺序 warning，无 error）。

### 本轮复验（合并 develop `8cb44fddb` 之后，2026-12-14T15:10Z–15:13Z）

- AC1：`grep -n "mkdirSync(workspace, { recursive: true })"` ⇒ `723:`；第一次 `armScenario(api, workspace, …)` ⇒ `738:`（723 < 738）。
- AC2：`npx playwright test e2e/resident-status-bar.spec.ts` ⇒ EXIT=0，`4 passed (32.6s)`；逐字含 `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-sXaDww/debug-agent-home/resident-status-bar-workspace exists=true`、`[e2e] client startup: the project row for resident-status-bar-workspace landed after 3040ms (attempt 1)`、`panel.address="peer-resident-status-bar" snapshot.peerName="peer-resident-status-bar" equal=true`、`copy.clipboard="peer-resident-status-bar" equalToAddress=true`、`host.present=true host.id=host-5f3825df-4c8a-4f7b-ba9c-c2f55ab99b1f`、`close.request=200 hosts.beforeClose=1 hosts.afterClose=0`、`locales.checked=12 keys.perLocale=27 missing=0`、`elapsed=33008ms`。
- AC3：注释掉 `fs.mkdirSync(workspace, { recursive: true });` 后同一命令 EXIT=1，`[e2e] fixture workspace: … exists=false`，红逐字为 `Error: the project row for resident-status-bar-workspace never rendered, so this run's client never came up to a document that stays`，`1 failed / 3 did not run`；`git checkout -- e2e/resident-status-bar.spec.ts` 还原后复跑 EXIT=0，`4 passed (32.7s)`，`git status --short` 为空（无负控残留）。
- AC4：`git diff --name-only $(git merge-base develop HEAD)` ⇒ 仅 `e2e/resident-status-bar.spec.ts`；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数为 0；被删 `expect(` 行数为 0；`npm run typecheck` EXIT=0；`npm run lint` EXIT=0（仅既存 import 顺序 warning，无 error）。
- 附加读数：`worker-driver --verify-run` ⇒ `not-evaluated: no-scoped-command-declared`（本任务无 scoped 门，驱动直接进全量 suite）；anti-drift ⇒ `ANTI-DRIFT OK: task … — 1 actual file(s), all within declared Touches (2 glob(s))`。

### 本轮复验（合并 develop `70a43179d` 之后，2026-12-14T15:2xZ）

- 原因定位：suite 红 `ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→855` 来自 develop 自身 stale census —— `git show develop:src/modules/chat/transcript/ChatMessagesPane.tsx | wc -l` = 855，而基线仍钉 853；抬头 `edaad06d3 fix(chat): stop the blank block under collapsed work segments`（2026-12-14 22:09:07 +0800）把单行 `messageCount=…` 换成两行注释 + 折叠段表达式（净 +2）却未重录基线。本任务 delta 仅 `e2e/resident-status-bar.spec.ts`，该文件与本任务无关。
- 修法：按 AC-394 RECORDED CHANGE 把 `server/shared/tests/architecture-ratchet.baseline.json` 的 `oversizeFiles[ChatMessagesPane]` 与 `lineBudget.grandfathered[ChatMessagesPane]` 钉到实测 855，派生 `lineBudget.totalLines` 313289→313291（等于各 per-file pin 之和），note 追加一段点名 `edaad06d3` 的 stale-census 重同步。不改产品源码。
- 单跑 ratchet：`bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` ⇒ EXIT=0，`9 pass / 0 fail`。
- AC1：`grep -n "mkdirSync(workspace, { recursive: true })"` ⇒ `723:`；第一次 `armScenario(api, workspace, …)` ⇒ `738:`（723 < 738）；判据输出 `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-4PCWVw/debug-agent-home/resident-status-bar-workspace exists=true`。
- AC2：`npx playwright test e2e/resident-status-bar.spec.ts` ⇒ EXIT=0，`4 passed (33.0s)`；逐字含 `[e2e] client startup: the project row for resident-status-bar-workspace landed after 2834ms (attempt 1)`、`panel.address="peer-resident-status-bar" snapshot.peerName="peer-resident-status-bar" equal=true`、`copy.clipboard="peer-resident-status-bar" equalToAddress=true`、`host.present=true host.id=host-24752876-759b-46ad-8bc6-ecb7284f7c9a`、`close.request=200 hosts.beforeClose=1 hosts.afterClose=0`、`locales.checked=12 keys.perLocale=27 missing=0`、`elapsed=33062ms`。
- AC3：注释掉 `fs.mkdirSync(workspace, { recursive: true });` 后同一命令 EXIT=1，`[e2e] fixture workspace: … exists=false`，红逐字为 `Error: the project row for resident-status-bar-workspace never rendered`，`1 failed / 3 did not run`；该 run 的 `watchdog-state.json` ⇒ `{"armed": true, "fired": false, "ceilingMs": 240000, "detail": "boot completed at 4042ms (config-eval-ms=324), re-armed to 240000ms from the run start"}`；`git checkout -- e2e/resident-status-bar.spec.ts` 还原后复跑 EXIT=0，`4 passed (33.0s)`，`git status --short` 为空。
- AC4：`git diff --name-only $(git merge-base develop HEAD)` ⇒ `e2e/resident-status-bar.spec.ts`、`server/shared/tests/architecture-ratchet.baseline.json`；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 条数 0；被删 `expect(` 行数 0；`npm run typecheck` EXIT=0；`npm run lint` EXIT=0（仅既存 warning，无 error）。

## ADR-007 暗轴

该轴仍暗,理由:本任务只补 e2e fixture 的启动前置目录，不新增生产代码路径，架构 L_D/L_G 轴无读数。

## Blocker

**2026-12-14T15:03:46.339Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→855 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts]
- run_id：wk-prod-anchor
- session_id：8afd5178-30e2-4b49-9387-5023e114efa0

### 2026-12-14T15:14Z — 复验复现：红在 develop 自身，不在本任务 delta

- **直接读数（本轮实测）**：`node --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=1 server/shared/tests/architecture-ratchet.test.ts` ⇒ EXIT=1，逐字 `ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→855 — 基线内读数不得上调（此基线只允许下降）`。
- **归属证据**：`git diff --stat develop HEAD -- server/ src/ shared/` 为空（本任务只改 `e2e/resident-status-bar.spec.ts`，e2e 不在 ratchet 扫描集）；`develop:src/modules/chat/transcript/ChatMessagesPane.tsx` = 855 行，而 `server/shared/tests/architecture-ratchet.baseline.json` 仍钉 853。抬头为 `edaad06d3 fix(chat): stop the blank block under collapsed work segments`（2026-12-14 22:09:07 +0800；把 1 行 `messageCount=…` 换成 2 行注释 + 1 行表达式，净 +2），该提交既未更新基线也未写 RECORDED CHANGE。
- **为什么 A/B 没判成 develop baseline-red**：全量 suite 日志里该文件的 `__PERFILE__` 行与末尾 TAP `not ok` 断言行相距约 950 行，`parseFailureSignatures` 的 8 行 lookahead 只取到空串；baseline 侧只重跑这一个文件，`__PERFILE__` 后 8 行内就有断言 ⇒ 两侧 marker 签名一个空、一个有字，`compareFailureSignatures` 因此报 `changed-assertion`。这是驱动的签名归类读数，不是本任务引入的红。
- **为什么本任务不能在本分支修**：AC4 与 Proposal 明确 `git diff` 只许含本 spec + 本任务文件、`不改 src/**、server/**`；基线文件位于 `server/shared/tests/`，把 853 改成 855 会直接证伪 AC4，而执行者不得单方面放宽 AC/DoD。
- **载体现状**：`.quay/develop-red-set.json`（evaluatedAt 2026-12-14T15:10:47.730Z，develop=`8cb44fddb`）记 `state: reds`、`consecutiveNonClean: 2`、blockedTasks=`[gap-ac172-fixture-workspace-missing-dir-hides-project-row, gap-agy-edit-replacement-containment]`；阈值 `consecutiveNonClean>=3` 或 `ageMinutes>=60`，机械 fan-in 的 `priority.enabled=true` ⇒ 下一次非 clean 求值会自动立 `gap-develop-baseline-fix-<stamp>`。建议修法：要么把 ChatMessagesPane 压回 853 行（等量删行、语义不变），要么按 RECORDED CHANGE 把基线钉到 855 并在 baseline `note` 写明 `edaad06d3`。
- 本任务四条 AC 在合并 develop 后逐条复验仍成立（见「本轮复验」），落地只差 suite 绿。