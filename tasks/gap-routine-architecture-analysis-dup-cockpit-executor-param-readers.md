---
id: gap-routine-architecture-analysis-dup-cockpit-executor-param-readers
title: "architecture-analysis: Two sibling executors in the same package carry
  byte-identical param readers (`requiredString`, only the error prefix differs)
  and the same SESSION_NOT_FOUND"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
Two sibling executors in the same package carry byte-identical param readers (`requiredString`, only the error prefix differs) and the same SESSION_NOT_FOUND→404/RUN_IN_PROGRESS→409/...→502 switch (named statusForRefusal vs refusalStatus); two structural clone groups at 4 stmts/30 tokens, and neither symbol appears in .quay/routine-findings.jsonl or tasks/.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`requiredString`、`statusForRefusal`、`refusalStatus`
- 涉及文件：
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts:47`
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts:62`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts:377`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts:168`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Extract one existing-package helper (e.g. a cockpit-executor-params.ts beside the executors) exporting requiredString(params, field, action) and refusalStatus(code); both executors import it — no new package directory.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-cockpit-executor-param-readers`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/cockpit/cards/cockpit-session-send.executor.ts`
- `server/modules/cockpit/cards/cockpit-session-start.executor.ts`
- `server/modules/cockpit/cards/cockpit-executor-params.ts`
- `tasks/gap-routine-architecture-analysis-dup-cockpit-executor-param-readers.md`

## 处置与证据（AC 逐条）

AC1 —— 复核并处置：**已修掉**。finding 的两个结构克隆组被 archguard 0.1.45 自己的
`detectDuplicates` 在原树上逐字复现（`requiredString` 4 stmts/72 tokens；`statusForRefusal` vs
`refusalStatus` 6 stmts/40 tokens），随后按下述方式消除：新建同包文件
`server/modules/cockpit/cards/cockpit-executor-params.ts`（不是新包目录），导出
`requiredString(params, field, action)` 与 `refusalStatus(code)`；两个执行器改为从它导入，并把各自的
executor id 作为 `action` 传入，因此 `session.send requires a non-empty \`x\`` 文案与
404/409/403/400/502 的状态映射逐字不变。

AC2 —— 处置可核（实跑读数）：
- 类型检查：`npx tsc --noEmit -p server/tsconfig.json` → exit 0
- 行为回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/cockpit/tests/cockpit-session-executors.test.ts` → 16/16 pass（含 SESSION_NOT_FOUND→404、RUN_IN_PROGRESS 拒绝、reply 优先于 text、start 的 400 拒绝等既有断言）
- 兄弟测试：`cockpit-session-start-model-selection.test.ts` + `cockpit-fleet-card-provider.test.ts` → 37/37 pass
- 重复度 A/B（同一检测器、同一参数，archguard 0.1.45 `detectDuplicates`，scope
  `server/modules/cockpit`，minStatements=4 / minTokens=30，不含测试文件）：
  - develop 树：totalGroups=2，groupsTouchingExecutors=2（正是本条 finding 的两组）
  - 本 worktree：totalGroups=0，groupsTouchingExecutors=0
- 全 `server` scope 同参数：22 → 20 组，减少数恰为被抽出的这两组；`scannedFiles` 694 → 695（新增 1 个 helper 文件）
- L_D archguard: duplicateGroups_total=20, duplicateGroups_cockpit=0, groupsTouchingExecutors=0
- 说明：`server/shared/tests/architecture-ratchet.test.ts` 的 AC1/AC4 在 develop HEAD（89e6cb53c）本已红
  （`oversizeFiles server/index.ts 2959→2980`，由 2026-11-22 的 ff5b10c46 引入且未落 RECORDED CHANGE），
  本任务未改 `server/index.ts` 也不改任何基线；已在**未修改的 develop 检出**上复跑该文件确认同一红，
  属 develop 既存基线红，不是本改动的 delta。

DoD1：上面的判据均已实跑（见上）。DoD2：finding 由例程机械立案，修复与全部读数由本派发链执行，
例程本身没有代跑修复。

## Blocker

**2026-11-23T12:08:24.292Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/index.ts 2959→2980 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts,server/modules/reply-suggestions/tests/reply-suggestions-draft-rewrite-routes.test.ts]
- run_id：wk-prod-anchor
- session_id：6bf87d23-c052-469a-8ef5-220feb9644ef
