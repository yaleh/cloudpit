---
id: gap-routine-architecture-analysis-dup-jsonl-row-readers-discussion-liaison
title: "architecture-analysis: Fresh 2026-12-19 archguard duplicate scan of the
  server scope reports exactly 1 group (hash 52e19b19eaf72c41, 184 tokens / 16
  statements / 21 lines): readRow"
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
Fresh 2026-12-19 archguard duplicate scan of the server scope reports exactly 1 group (hash 52e19b19eaf72c41, 184 tokens / 16 statements / 21 lines): readRows is byte-identical in discussion-records.ts:125-145 and liaison-store.ts:46-66 except the corruption label ('discussion' vs 'liaison'); the adjacent appendRow pair (:147 / :68) is identical too but sits below the 6-statement floor. src and shared scans report 0 groups.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797649332436` · ts `2026-12-19T03:02:12.436Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|dup-jsonl-row-readers-discussion-liaison`
- 观测符号：`readRows`、`appendRow`
- 涉及文件：
- `server/modules/discussions/discussion-records.ts:125`
- `server/modules/liaison/liaison-store.ts:46`
- `server/modules/discussions/discussion-records.ts:147`
- `server/modules/liaison/liaison-store.ts:68`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Extract one JSONL store helper (readJsonlRows/appendJsonlRow taking a store label for the corruption message) into server/shared/utils next to parseJsonObjectRecord, import it from both stores, add accept/corrupt/ENOENT/append unit readings, and re-scan to 0 groups.

## Disposition
修掉。`readRows`/`appendRow` 的字节级克隆抽成零依赖叶子
`server/shared/utils/serialization/jsonl-store.ts`（`readJsonlRows(filePath, storeLabel)` /
`appendJsonlRow(filePath, row)`，与 `parseJsonObjectRecord` 同子包），经 `serialization/index.ts`
re-export 到 `@/shared/utils.js`；`discussion-records.ts` 与 `liaison-store.ts` 删除本地副本并改为
导入共享实现。corruption 标签作为参数保留（`discussion store` / `liaison store`），错误文案逐字不变。

## Evidence
- 基线（本 worktree，改动前）archguard `detectDuplicates(root, ['server'], {minStatements:6,minTokens:50})`：
  `groupCount=1`，hash `52e19b19eaf72c41`，184 tokens / 16 statements / 21 lines，
  members=`discussion-records.ts:125-145` + `liaison-store.ts:46-66` —— 与 finding 逐字段一致。
- 修复后同一调用：`groupCount=0`，目标 hash 消失（src/shared 原本即为 0）。
- 单元读数：`npx tsx --test --tsconfig server/tsconfig.json` 跑
  `shared-utils-helpers` / `discussions-records-lifecycle` / `liaison-deliver` = 24 pass / 0 fail；
  新增 accept（append 建目录并按序读回）/ blank-line skip / corrupt-line（命名 file:line）/
  ENOENT（缺文件即空 store）四个读数。
- 棘轮：`architecture-ratchet` / `server-import-cycle-budget` / `cloudpit-goal-exit-gate` /
  `shared-domain-boundary` = 35 pass / 0 fail（scope=server cycles=0 maxScc=1；lineBudget pinned total 下降）。
- 棘轮 pin 下调（本轮补）：共享抽取使 `discussion-records.ts` 307→279 行、`serialization/index.ts`
  307→309 行，grandfathered 总行数 312730→312704；`architecture-ratchet-pin-freshness.test.ts`
  + `architecture-ratchet.test.ts` = 13 pass / 0 fail（lineBudget pin=312704 measured=312704）。
- `npx tsc --noEmit -p server/tsconfig.json` exit 0。

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|dup-jsonl-row-readers-discussion-liaison` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-19T03:02:12.436Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-jsonl-row-readers-discussion-liaison`（routine `architecture-analysis`，runId `architecture-analysis-1797649332436`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑
- L_G cycles=0 (server-import-cycle-budget, scope=server; maxScc=1)

## Touches
- `server/modules/discussions/discussion-records.ts`
- `server/modules/liaison/liaison-store.ts`
- `server/shared/utils/serialization/jsonl-store.ts`
- `server/shared/utils/serialization/index.ts`
- `server/shared/tests/shared-utils-helpers.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-dup-jsonl-row-readers-discussion-liaison.md`

## Blocker

**2026-12-19T03:20:43.025Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet-pin-freshness.test.ts:   AssertionError [ERR_ASSERTION]: ratchet-freshness: lineBudget <total> pin=312730 measured=312704 — pin 高于实测（陈旧余量，须按实测下调） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet-pin-freshness.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：690c9416-65ce-43dc-8bde-2c4d0fc7c961

