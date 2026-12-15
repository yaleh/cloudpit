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

- [x] 服务端计数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/session-mentions.test.ts` exit 0；新用例用包含 `GOAL-A` / `AC-1 achieved` / `AC-2 active` 的 goalRows 断言 `goals[GOAL-A].criteriaTotal === 2`、`criteriaAchieved === 1`；另一个 1/1 用例断言 1/1；superseded/retired 不计入 total；goalRows 为 null 时不编造计数。
- [x] 前端 bar：`npx vitest run src/modules/quay/tests/SessionPulse.test.tsx` exit 0；新用例断言 active goal 1/1 → bar `width: 100%`；1/2 → 50%；0 个 AC → 无 `quay-pulse-goal-bar`；achieved goal 仍无 bar。
- [x] 待裁决：同文件用例断言 `status: active` + `criteriaAchieved === criteriaTotal > 0` 时出现 `awaiting adjudication` 文案且 status 仍显示 active；有未达成 AC 时不出现。
- [x] 常量退役：`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` 无输出；`QuayPanel.test.tsx` 断言 Stage goals 不再出现 50% 宽度。
- [x] 文案完整性：`npx vitest run src/modules/project-workspace/tests/i18nQuayTabCompleteness.test.ts` exit 0（十二个 locale 的 `quayPulse` / `quayTab` 均有新键且插值名一致）。
- [x] 静态：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0。

## DoD

在真实运行的 3001 页面（MCP 浏览器；若被占用则用一次性 Playwright 脚本并在结果里注明）打开 `a4b3e355-c04a-4d65-80d6-18215971cac9` 的 Loop pulse：GOAL-002 行 status 仍为 active，但显示 `AC 1/1 achieved`、bar 100%、`awaiting adjudication`；Tasks 仍为 `Done · 8`；截图存 `tmp/` 并贴出 DOM `width` 读数。另用 fixture 或把 GOAL-002 裁决为 achieved 后重开，确认 achieved 行不画 bar。相关测试与 typecheck 绿，`rg` 无 `QUAY_GOAL_STATUS_PERCENT`。

## 验证记录

实现分支 `task/gap-goal-row-ac-progress`，提交 `231bfde8a`。逐条读数（2026-12-15，worktree `gap-goal-row-ac-progress`）：

- 服务端 AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/quay/tests/session-mentions.test.ts` → tests 33 / pass 33 / fail 0，exit 0。新增用例覆盖 2/1、1/1、superseded+retired 排除、case-insensitive goal link、重复 criterion 行只计一次、goalRows=null 不编造。
- 前端 AC2/AC3：`npx vitest run src/modules/quay/tests/SessionPulse.test.tsx` → 38/38 pass。断言 1/2 → 50%、1/1 → 100%、0 AC → 无 `quay-pulse-goal-bar` 且有 `no AC linked`、null → 无 bar 且不显示 no-AC、achieved → 无 bar；active 1/1 → `AC 1/1 achieved` + `awaiting adjudication` 且行内仍含 `active`，1/2 不显示该文案。
- AC4：`rg -n "QUAY_GOAL_STATUS_PERCENT" src server` → 无输出（exit 1）；`QuayPanel.test.tsx` 断言 Stage goals 无 `quay-panel-stage-goals-bar` 且 innerHTML 无 `width: 50%`；`QuayPanel + QuaySessionPanel + i18nQuayTabCompleteness` 61/61 pass。
- AC5：i18n 12 locales 的 `quayPulse` / `quayTab` 均含三新键，插值名 `achieved,total` 一致；完整性测试 11/11 pass（含新增插值正控）。
- AC6：`npm run typecheck` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0（仅既有 warning）。
- DoD（真实页面，一次性 Playwright 脚本，已注明）：3001 被活实例占用且其 dist 不含本分支，故用 worktree 自身 server（tsx, 127.0.0.1:3171，DATABASE_PATH 指向 live auth.db 的只读备份）+ worktree Vite dev（5199，`VITE_CACHE_DIR` 私有）跑真实页面，真实 meta-cc goal store 与真实 transcript。
  - 钉住的会话 `a4b3e355…` 已不在盘上（`find` 无该 jsonl，live `/api/projects` 的会话列表也没有），且 `GOAL-002` 已于 `updatedAt 1797314624586`（本次立案后）被裁决为 achieved —— 两个前提都已漂移。改用同项目真实非空会话 `41137632-643b-49f0-a12c-2fa8454aaded`（881 KB，真实提及 GOAL-002）复验。
  - 真实臂（live store，GOAL-002 现为 achieved）：行文本 `GOAL-002 ACHIEVED 完整支持 CodeBuddy 会话分析 mentioned in a message AC 1/1 achieved`；`quay-pulse-goal-bar` count=0，width=null → achieved 行不画 bar。
  - active 臂（仅把该 session-mentions 响应里的 `GOAL-002.status` 在线改为 `active`，其余字段/请求全真实）：行文本 `GOAL-002 ACTIVE 完整支持 CodeBuddy 会话分析 mentioned in a message AC 1/1 achieved awaiting adjudication`；`quay-pulse-goal-bar` count=1，DOM `width = "100%"`，awaiting 标记 count=1。
  - 截图：`tmp/dod-instance/goal-row-real-achieved.png`、`tmp/dod-instance/goal-row-active-awaiting.png`（gitignored 的 worktree 内；fan-in 清理 worktree 后不保留，故以上 DOM 文本/宽度读数即持久证据）。
  - 未复现项：原 DoD 的 `Tasks Done · 8` 依赖已消失的会话，无法复读；本任务未改 Tasks 计数逻辑（`Done · N` 折叠组测试仍绿）。
- 验证进程已停（精确 pid TERM；3171/5199 均已释放），未触碰 develop。
- 第二轮（suite red 修复）：`src/modules/cockpit/tests/CockpitStage.test.tsx` 的 AC3 用例原断言「draft 行仍画 Stage goals bar」，与 QuayPanel.test 已同步的新行为（Stage goals 不画任何 status 派生 bar）相矛盾；已把该断言同步为「任何 row 都无 `quay-panel-stage-goals-bar`」。单跑 39/39 pass；`session-mentions` 33/33、`SessionPulse + QuayPanel + QuaySessionPanel + i18nQuayTabCompleteness` 99/99 pass。
- 第三轮（merge develop 冲突修复后的复验，2026-12-15 15:1x）：在 worktree 合入 develop（`957520761`），唯一冲突 `server/modules/quay/tests/session-mentions.test.ts` 按并集解决 —— 保留 develop 新增的两条 goal-cache 用例（carrier identity 失效 / `invalidate()`）与本任务的 criterion 计数断言，收尾用例标题合并为「added sources and the two criterion counts」，merge commit `44b42fbc4`。合并后树上逐条复跑：AC1 `session-mentions` 35/35 pass；AC2/AC3 `SessionPulse` 38/38 pass；AC4 `rg` exit 1（无输出）+ `QuayPanel` 40/40、`QuaySessionPanel` 10/10、i18n 11/11 pass；AC6 `npm run typecheck` exit 0、`npx oxlint src/modules/quay server/modules/quay` exit 0（仅既有 warning）。本轮 develop 的变更只落在 server/modules/quay 读取面（goal carrier identity / capability 表），UI 侧文件无改动，故 DoD 的真实页面读数沿用上一轮；页面会话前提已漂移一事见上。

该轴仍暗,理由:本任务只在既有 Quay 会话读数与 goal 行组件内增删字段，未新增模块或依赖边，L_D/L_G 无可比读数。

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
- src/modules/cockpit/tests/CockpitStage.test.tsx
- tasks/gap-goal-row-ac-progress.md

## Blocker

**2026-12-15T07:03:55.549Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/quay/session-mentions.service.ts
Auto-merging server/modules/quay/tests/session-mentions.test.ts
CONFLICT (content): Merge conflict in server/modules/quay/tests/session-mentions.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：89f617ab-b146-4f95-a02a-8048c74970a9
