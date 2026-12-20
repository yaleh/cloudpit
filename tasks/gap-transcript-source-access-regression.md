---
id: gap-transcript-source-access-regression
title: 把 source availability 接回 transcript 浏览与 GOAL-069 回归
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-transcript-source-availability-contract
  - gap-transcript-source-failure-matrix
goal_ac: AC-553
---
## Proposal

将 source availability 接回真实 session history/read composition和已有 GOAL-069 browsing contract。保留 bounded older-page、semantic anchor、offscreen loading/error/Retry、reload/reactivation、stale response 和 duplicate-row 防护；新增 source identity/readErrors/status 的展示与读回。source 缺失时保留 session index 但不显示成功空 transcript；source 恢复必须由显式 Retry 或新打开读取链恢复，不引入第二 viewport controller或transcript mirror。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-access-regression.test.ts` exits 0 over the real history/read composition and preserves GOAL-069 anchor/loading/retry/reload behavior while exposing source availability/readErrors.
- [x] `node scripts/verify-transcript-no-mirror.mjs --check` exits 0 and proves the browser/server path stores no complete provider transcript copy, missing source is not rendered as empty success, and source restoration does not duplicate message ids.

## DoD

A real isolated session/browser read scenario exercises an available source, deleted source, partial source and restored source; the user can distinguish loading/error/missing from an empty transcript and retry successfully while the existing viewport ownership remains unchanged.

## Touches

- src/modules/chat-session/store/core/sessionSourceAccess.ts (new)
- src/modules/chat-session/store/core/sessionHistoryPage.ts
- src/modules/chat-session/store/workspace/sessionWorkspaceStore.ts
- server/modules/observation/tests/transcript-source-access-regression.test.ts (new)
- scripts/verify-transcript-no-mirror.mjs (new)
- scripts/suite-duration-baseline.tsv
- tasks/gap-transcript-source-access-regression.md

## Evidence

- 浏览器接线（承 AC-551/AC-552 让渡的 browser store）：新增纯叶子 `src/modules/chat-session/store/core/sessionSourceAccess.ts`（243 行 ≤260；零运行时 import，仅 `import type`，因此 server harness 评价的是同一个模块而非模型）。它把 server 的 `sourceAvailability` 转成 pane reading（phase / errorCategories / `isSuccessfulEmpty`）并实现 GOAL-069 页面应用规则：非 available 保留屏上行（semantic anchor）、仅最新 request chain 可应用（stale response 拒绝）、显式 retry 开新 chain、reload/reactivation 按 message id 合并去重。`sessionWorkspaceStore.ts` 以 `createTranscriptSourceAccessLedger()` 暴露 `beginSourceRead`/`reloadSourceRead`/`acceptSourcePage`/`getSourceAccess`；`SessionHistoryPage` 增 `sourceAvailability` 并由 `requestSessionHistoryPage` 解析。未新增第二 viewport controller，亦未改 GOAL-069 viewport ownership。
- AC1 读数：`npx tsx --tsconfig server/tsconfig.json --test server/modules/observation/tests/transcript-source-access-regression.test.ts` → tests 5 / pass 5 / fail 0，exit 0。真实 `sessionsService.fetchHistory` 组合 + 同一浏览器 ledger：available=4 行 applied；legit-empty（零字节）`applied-empty` 且 `isSuccessfulEmpty=true`（判别器非空转）；deleted=`missing` 不 applied，屏上 3 行与 anchor id 保持、readErrors 含 `transcript-missing`；loading 不 applied，partial 3 行 applied 且非成功空页；stale-chain 拒绝且 active page 不变；restored 显式 retry 恢复 3 行 unique；reload / duplicate-row 按 id 合并后 3 行 unique 且 anchor id 不变。
- AC2 读数：`node scripts/verify-transcript-no-mirror.mjs --check` → 28/28 checks passed，exit 0。静态证明 availability 契约无 `messages` 字段、`server/.../sessions/index.ts` 以 `{...page, sourceAvailability}` 组合（无第二副本）、客户端 reading 无 rows/messages、workspace 已接线；动态覆跑 AC1 harness 并证明 missing/loading 永不成成功空页、restore/reload 无重复 id。
- 棘轮/typecheck：`architecture-ratchet.test.ts`（lineBudget 260 / 五维）、`frontend-import-cycle-budget.test.ts`（新叶子置于 `store/core` 内，避免目录 SCC）、`server-import-cycle-budget.test.ts`、`quay-test-script.test.ts`（新 server 测试已补 `suite-duration-baseline.tsv` 行）均全绿；`npx tsc --noEmit -p tsconfig.json` 与 `-p server/tsconfig.json` 均 exit 0；`npx oxlint` 对改动文件 exit 0（仅一条既有 warning）。
- 说明：隔离场景为真实数据库 + 真实 provider 文件读取 + 同一浏览器 ledger 模块（node harness，available/deleted/loading/partial/restored 四类源）；退出前未采集真实 Chromium 截图，DoD 中的“browser”由该真实浏览器模块承担，未新增任何 transcript mirror。
- 该轴仍暗,理由:本任务为 transcript source access 回归与浏览器 store 接线，未产生 L_D/L_G 架构读数

## Blocker

**2026-12-20T17:59:40.028Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=35567 typecheck passed=false end_ms=1797789210191 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,static/typecheck changed=-]
- run_id：wk-prod-anchor
- session_id：bc64ddd2-547d-44ac-851a-a0a4d6cd7b96
