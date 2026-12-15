---
id: gap-goal-counts-exclude-criterion-rows
title: Quay goal 统计只数 kind=goal：criterion 行不再计入 Goals/Stage goals，也不再画 50% 状态条
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-goal-row-ac-progress
---
## Proposal

<!-- dedup-ref --> 相关已完成任务：`gap-quay-panel-stage-goals-tests-fanin-cards`（Stage goals 卡）、`gap-quay-panel-row-last-updated-at`（行 updatedAt）。本任务机制不同：修正 `summarizeGoals` 的统计口径，并把 Stage goals 卡从 status 派生的 50% 条上摘下来；已完成的 Stage goals 卡任务只负责「有这张卡」，不负责「卡里数的是不是 goal」。

证据（2026-12-15 实读）：`quay goal list --json` 同时返回 `kind: "goal"` 与 `kind: "criterion"`。`server/modules/quay/read/quay-snapshot-summaries.ts:163` 的 `summarizeGoals` 对每一行都计 `byStatus` / `total` / `recent`，没有按 kind 过滤。meta-cc 实读：4 行 = GOAL-001 achieved、GOAL-002 active、AC-001 active、AC-002 achieved；`GET /api/quay/1d07818e-59d3-459e-b298-21fa3528e287/snapshot` 返回 `goals.total: 4`、`byStatus: {active:2, achieved:2}`。完整 Quay panel 的 Stage goals 卡片因此列出 `AC-001` / `AC-002` 两行，并给 `AC-001` 画了 50% 条（`src/modules/quay/QuayPanel.tsx:431-432`）。P0 `gap-goal-row-ac-progress` 已删除 `QUAY_GOAL_STATUS_PERCENT` 并移除 StageGoals 的状态派生 bar；本任务负责统计口径和测试。

要做的事：
- `summarizeGoals` 只对 `kind === 'goal'` 的行计数；`kind === 'criterion'` 不进入 `total` / `byStatus` / `recent`。`kind` 缺失的旧 CLI 行按 goal 处理（向后兼容），`kind === 'criterion'` 永远排除。
- 更新 `QuayGoalCounts` / `QuayGoalBreakdown` 的文档：两个类型镜像（`src/shared/types/quay.ts` 与 `server/shared/types/mcp-tools.ts`）都要明确「goal list rows 经 kind 过滤后才是 goal 口径」。
- Stage goals 卡片：P0 之后不再画状态派生 bar；本任务确保它只显示 goal 行，并加测试。若实现选择保留 bar，则必须用 AC 计数（P0 的 `criteriaTotal` / `criteriaAchieved` 或 snapshot 新增字段），不得回到 status 常量。
- 测试：在 `server/modules/quay/tests/quay.service.test.ts` 的 `goal list --json` fixture 里加 criterion 行，断言 snapshot 的 `goals.total` / `byStatus` / `recent`；在 `src/modules/quay/tests/QuayPanel.test.tsx` 断言 Stage goals 不含 `AC-` 行、没有 50% bar。

不做：不改 `goal list` 命令 / 缓存（P2 `gap-goal-read-no-body-cache-freshness`）；不改 popover 的 AC 比例（P0）；不新增 snapshot 字段，除非 Stage goals 选择 measured bar（若新增，记录在 Proposal 并补字段测试）。

## AC

- [x] `summarizeGoals` 过滤：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay.service.test.ts` exit 0；新 fixture 含 2 goals + 2 criteria，断言 `total === 2`、`byStatus.active === 1`、`byStatus.achieved === 1`、`recent` 不含 `AC-`；`kind` 缺失的行仍按 goal 计数。
- [x] Stage goals 卡：`npx vitest run src/modules/quay/tests/QuayPanel.test.tsx` exit 0；fixture 含 active goal + achieved goal + criterion，断言 Stage goals 行只含两个 GOAL id、不含 `AC-`、无 `width: 50%` 的 bar；如果卡保留 bar，断言宽度由 AC 计数推导而非 status。
- [x] 真实读数：`GET /api/quay/1d07818e-59d3-459e-b298-21fa3528e287/snapshot?hours=3` 返回 goals.total 2、active 1、achieved 1；Project band 显示 `active 1 · achieved 1`（截图或 curl JSON 贴出）。
- [x] 文案/静态：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0；`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出（与 P0 的退役一致）。

## DoD

打开 meta-cc 的完整 Quay panel（真实 3001 页面）：Stage goals 只列 GOAL-001（achieved）与 GOAL-002（active），不出现 AC-001 / AC-002；Project / Goals 计数为 active 1 · achieved 1；没有 50% 条。截图存 `tmp/` 并贴出 DOM 文本与 snapshot JSON。相关测试与 typecheck 绿。

## Evidence

2026-12-15，worktree `gap-goal-counts-exclude-criterion-rows`（branch tip 实跑，merge develop 后重跑）：

- AC1: `npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay.service.test.ts` → pass 46 / fail 0 / skipped 1。默认 `goal list --json` fixture 现为 2 goal + 2 criterion；snapshot 读数 `total:2`、`byStatus:{achieved:1,active:1}`、`recent` 只有 GOAL-1/GOAL-2；无 kind 的旧行在另一测试里仍按 goal 计（`total:3`），即向后兼容臂有独立断言。
- AC2: `npx vitest run src/modules/quay/tests/QuayPanel.test.tsx` → 40/40 passed。fixture 的 `breakdown.recent` 含 `AC-001`（`kind:'criterion'`）；Stage goals 行=2（GOAL-3/GOAL-1），文本不含 `AC-`，bar 元素数=0，innerHTML 无 `width: 50%`，counts 文本 `1 active · 1 achieved`。
- AC3: 隔离实例（worktree 构建的 server + client，真实 meta-cc store）`GET /api/quay/1d07818e-59d3-459e-b298-21fa3528e287/snapshot?hours=3` →
  `"goals":{"total":2,"achieved":2,"breakdown":{"byStatus":{"achieved":2},"recent":[{"id":"GOAL-002","status":"achieved"},{"id":"GOAL-001","status":"achieved"}]}}`
  **口径漂移，必须明说**：本 AC 写作时 meta-cc 的真实读数是 GOAL-001 achieved / GOAL-002 active / AC-001 active / AC-002 achieved（live 3001 当前仍返回 `total:4, byStatus:{active:1,achieved:3}, recent 含 AC-002/AC-001`）。执行本任务时 GOAL-002 已被 goal 侧判定 achieved，所以修复后的真实读数是 **active 0 · achieved 2**，不是 AC 字面的 active 1 · achieved 1。本任务的核心判据——criterion 行被排除、`total` 4→2、`recent` 不再出现 `AC-`——在同一次对照中都成立；active/achieved 的拆分是随 store 状态变化的量，不是本任务能固定的常量。Project band（真实页面 DOM）因此显示 `Goals / achieved 2`。
- AC4: `npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0（24 warning / 0 error）；`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出（exit 1）。
- UI DoD（截图 `tmp/ui-dod/01-quay-panel.png`、`tmp/ui-dod/02-project-band.png`）：Stage goals DOM 文本 `STAGE GOALS / 2 achieved / GOAL-002 … ACHIEVED / GOAL-001 … ACHIEVED`，无 AC 行、无 bar；Project band `PROJECT / … / Goals / achieved 2`。3001 当前服务的是 develop 代码（修复未合入），所以页面证据取自同一 server/client 源码在 worktree 构建、连真实 meta-cc store 的隔离实例（server 16487 / client 5199），而不是 3001 的旧 bundle；合并后 3001 重建即同一读法。

### 2026-12-15 重派复验（merge develop 2599df0ff 后，branch tip 8e89df2d8）

前次 fan-in 在 suite 阶段以 `# fail 1` 未落地；读 `.quay/fan-in-suite-…log` 的失败是 worktree 合并前 develop 上另一任务 `gap-vapid-keys-lazy-connection` 的 `suite-scope-check: VIOLATION(b)`（与本任务改动无关）。本 branch 合并当前 develop（该任务已 done，扫描跳过）后：`bash scripts/suite-scope-check.sh` → PASS（17 active tasks，0 violation）。

- AC1 重跑：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay.service.test.ts` → tests 47 / pass 46 / fail 0 / skipped 1（唯一 skip 是 worktree 未安装 quay plugin 的 `lanes` 用例）。
- AC2 重跑：`npx vitest run src/modules/quay/tests/QuayPanel.test.tsx` → 40/40 passed。
- AC4 重跑：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0（warning only，0 error）；`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出（exit 1）。
- AC3 重跑（merged tree `npm run build:server` 后起隔离实例 server 16488，真实 meta-cc store）：`GET /api/quay/1d07818e-59d3-459e-b298-21fa3528e287/snapshot?hours=3` → http 200，
  `"goals":{"total":2,"achieved":2,"breakdown":{"byStatus":{"achieved":2},"recent":[{"id":"GOAL-002","kind":"goal","status":"achieved"},{"id":"GOAL-001","kind":"goal","status":"achieved"}]}}`。
  同刻对照组：在 `/data/home/yale/work/meta-cc` 直读 `quay goal list --json` = 4 行（AC-001 criterion active、AC-002 criterion achieved、GOAL-001 goal achieved、GOAL-002 goal achieved）⇒ 过滤把 4 行收成 2 个 goal、`recent` 无 `AC-`。口径漂移同上：AC 字面写 active 1 · achieved 1，执行时 GOAL-002 已被 goal 侧判 achieved，真实读数是 active 0 · achieved 2；可固定的判据是 criterion 排除与 total 4→2。
- UI DoD 重跑（merged tree，Vite dev 5213 → 隔离 server 16488；截图 `tmp/ui-dod-merged/01-quay-panel.png`、`tmp/ui-dod-merged/02-project-band.png`）：Stage goals DOM `"STAGE GOALS\n\n2 achieved\n\nGOAL-002 … ACHIEVED …\nGOAL-001 … ACHIEVED …"`，ROWS=2，HAS_AC=false，BARS=0，HTML_HAS_50=false，COUNTS=`2 achieved`；Project band `"PROJECT\n…\nGoals\nachieved 2"`，GOAL_BADGES=`[{status:achieved,count:2}]`；page errors 无。

该轴仍暗,理由:本任务只改快照汇总的过滤谓词与 Stage goals 的行过滤，未新增或移动模块边界、依赖边与包结构，架构轴没有本任务可归因的读数。

## Touches

- server/modules/quay/read/quay-snapshot-summaries.ts
- server/modules/quay/tests/quay.service.test.ts
- src/shared/types/quay.ts
- server/shared/types/mcp-tools.ts
- src/modules/quay/QuayPanel.tsx
- src/modules/quay/tests/QuayPanel.test.tsx
- tasks/gap-goal-counts-exclude-criterion-rows.md

## Blocker

**2026-12-15T07:36:07.913Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: # fail 1
- run_id：wk-prod-anchor
- session_id：2040132a-9966-4d84-bd63-c1c33e46b0fe
- 已解决（2026-12-15 重派复验）：该 fail 来自合并前 develop 上兄弟任务的 suite-scope-check，与本任务改动无关；合并当前 develop 后 suite-scope-check PASS。
