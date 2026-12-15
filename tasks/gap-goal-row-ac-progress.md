---
id: gap-goal-row-ac-progress
title: 会话 goal 行按已达成 AC 比例显示进度：active 不再恒画 50%，0 AC 不画条，AC 全达成标注待裁决
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

<!-- dedup-ref --> 相关已完成任务：`gap-quay-session-mentions-and-lanes-only-readings`（session-mentions 读数）、`gap-quay-pulse-popover-counts-band-and-inflight-list`（popover）、`gap-quay-panel-stage-goals-tests-fanin-cards`（Stage goals 卡）。本任务机制不同：不改读取通道，只把 goal 行的进度从 status 常量改成「已达成 AC / 关联 AC」的可测比例；与 P1 `gap-goal-counts-exclude-criterion-rows`、P2 `gap-goal-read-no-body-cache-freshness` 分开验收。

证据（2026-12-15 实读）：会话 `a4b3e355-c04a-4d65-80d6-18215971cac9`（meta-cc，projectId `1d07818e-59d3-459e-b298-21fa3528e287`）中 8 个 task 全 done、`AC-002` 已 achieved、`GOAL-002` 仍 active；popover 的 GOAL-002 行显示 `via 8 tasks`、bar `width: 50%`。`quay goal list --json --no-body` 的实际记录是 `AC-002 (kind=criterion, goal=GOAL-002) achieved`、`GOAL-002 (kind=goal) active`。根因是 `src/modules/quay/SessionTaskRows.tsx:177` 用 `QUAY_GOAL_STATUS_PERCENT[goal.status]`，而 `src/shared/constants.ts:736` 把 `active` 固定成 50；`SessionMentionGoalReading`（`server/modules/quay/session-mentions.service.ts:101`）没有 AC 计数，尽管 `session-mentions.service.ts:481-489` 已经读到了 criterion 行。

要做的事：
- 服务端在现有 goalRows 循环里按 `kind === 'criterion'` 且 `goal` 指向当前 goal 统计 `criteriaTotal` / `criteriaAchieved`（`status === 'achieved'` 计入 achieved；total 排除 superseded/retired；goal id 大小写不敏感；同一 criterion 行只计一次）。
- `SessionMentionGoalReading` 与 `QuaySessionMentionGoal` 增加两个字段，文档写清语义；goal 读数失败时不得编造计数。
- `SessionGoalRow`：`criteriaTotal > 0` 时 bar 宽度 = `criteriaAchieved / criteriaTotal`；`criteriaTotal === 0` 时不画 bar 并显示 no-AC 文案，不得用 0/50 兜底；`status === 'active' && criteriaTotal > 0 && criteriaAchieved === criteriaTotal` 时显示 `awaiting adjudication`。status 文本保持 active；achieved goal 继续不画 bar。
- 文案：`quayPulse.criteriaAchieved`（带 `{{achieved}}` / `{{total}}`）、`quayPulse.awaitingAdjudication`、`quayPulse.noAcLinked`，以及 `quayTab` 同名三键；十二个 locale 的 `common.json` 同步，插值名必须一致。
- 退役 `QUAY_GOAL_STATUS_PERCENT`：`SessionGoalRow` 与 `QuayPanel` 的 StageGoals 都不再引用；为避免删除常量后编译断裂，本任务同时把 StageGoals 的状态派生 bar 移除（Stage goals 卡此时只显示状态文本；它的 goal/criterion 统计口径由 P1 收口）。删除后 `rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 必须无输出。

不做：不改 `goal list` 命令、不改 goal 缓存 TTL、不改 `summarizeGoals` 的 kind 过滤（P1）、不改 quay CLI。

## AC

- [ ] 服务端计数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/session-mentions.test.ts` exit 0；新用例用包含 `GOAL-A` / `AC-1 achieved` / `AC-2 active` 的 goalRows 断言 `goals[GOAL-A].criteriaTotal === 2`、`criteriaAchieved === 1`；另一个 1/1 用例断言 1/1；superseded/retired 不计入 total；goalRows 为 null 时不编造计数。
- [ ] 前端 bar：`npx vitest run src/modules/quay/tests/SessionPulse.test.tsx` exit 0；新用例断言 active goal 1/1 → bar `width: 100%`；1/2 → 50%；0 个 AC → 无 `quay-pulse-goal-bar`；achieved goal 仍无 bar。
- [ ] 待裁决：同文件用例断言 `status: active` + `criteriaAchieved === criteriaTotal > 0` 时出现 `awaiting adjudication` 文案且 status 仍显示 active；有未达成 AC 时不出现。
- [ ] 常量退役：`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出；`QuayPanel.test.tsx` 断言 Stage goals 不再出现 50% 宽度。
- [ ] 文案完整性：`npx vitest run src/modules/project-workspace/tests/i18nQuayTabCompleteness.test.ts` exit 0（十二个 locale 的 `quayPulse` / `quayTab` 均有新键且插值名一致）。
- [ ] 静态：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0。

## DoD

在真实运行的 3001 页面（MCP 浏览器；若被占用则用一次性 Playwright 脚本并在结果里注明）打开 `a4b3e355-c04a-4d65-80d6-18215971cac9` 的 Loop pulse：GOAL-002 行 status 仍为 active，但显示 `AC 1/1 achieved`、bar 100%、`awaiting adjudication`；Tasks 仍为 `Done · 8`；截图存 `tmp/` 并贴出 DOM `width` 读数。另用 fixture 或把 GOAL-002 裁决为 achieved 后重开，确认 achieved 行不画 bar。相关测试与 typecheck 绿，`rg` 无 `QUAY_GOAL_STATUS_PERCENT`。

## Touches

- server/modules/quay/session-mentions.service.ts
- server/modules/quay/tests/session-mentions.test.ts
- src/shared/types/quay.ts
- src/modules/quay/SessionTaskRows.tsx
- src/modules/quay/SessionPulsePopover.tsx
- src/modules/quay/QuaySessionPanel.tsx
- src/modules/quay/QuayPanel.tsx
- src/shared/constants.ts
- src/modules/i18n/locales/*/common.json
- src/modules/project-workspace/tests/i18nQuayTabCompleteness.test.ts
- src/modules/quay/tests/SessionPulse.test.tsx
- src/modules/quay/tests/QuaySessionPanel.test.tsx
- src/modules/quay/tests/QuayPanel.test.tsx
- tasks/gap-goal-row-ac-progress.md