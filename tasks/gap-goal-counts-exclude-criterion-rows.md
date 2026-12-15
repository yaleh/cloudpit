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

- [ ] `summarizeGoals` 过滤：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/quay.service.test.ts` exit 0；新 fixture 含 2 goals + 2 criteria，断言 `total === 2`、`byStatus.active === 1`、`byStatus.achieved === 1`、`recent` 不含 `AC-`；`kind` 缺失的行仍按 goal 计数。
- [ ] Stage goals 卡：`npx vitest run src/modules/quay/tests/QuayPanel.test.tsx` exit 0；fixture 含 active goal + achieved goal + criterion，断言 Stage goals 行只含两个 GOAL id、不含 `AC-`、无 `width: 50%` 的 bar；如果卡保留 bar，断言宽度由 AC 计数推导而非 status。
- [ ] 真实读数：`GET /api/quay/1d07818e-59d3-459e-b298-21fa3528e287/snapshot?hours=3` 返回 goals.total 2、active 1、achieved 1；Project band 显示 `active 1 · achieved 1`（截图或 curl JSON 贴出）。
- [ ] 文案/静态：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0；`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出（与 P0 的退役一致）。

## DoD

打开 meta-cc 的完整 Quay panel（真实 3001 页面）：Stage goals 只列 GOAL-001（achieved）与 GOAL-002（active），不出现 AC-001 / AC-002；Project / Goals 计数为 active 1 · achieved 1；没有 50% 条。截图存 `tmp/` 并贴出 DOM 文本与 snapshot JSON。相关测试与 typecheck 绿。

## Touches

- server/modules/quay/read/quay-snapshot-summaries.ts
- server/modules/quay/tests/quay.service.test.ts
- src/shared/types/quay.ts
- server/shared/types/mcp-tools.ts
- src/modules/quay/QuayPanel.tsx
- src/modules/quay/tests/QuayPanel.test.tsx
- tasks/gap-goal-counts-exclude-criterion-rows.md