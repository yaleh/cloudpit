---
id: gap-routine-architecture-analysis-duplicate-ratchet-fixture-false-zero
title: "architecture-analysis: The committed fixture pins server=0 and cites
  'index.json scopes[].totalGroups', but .archguard/query/duplicates/index.json
  contains only a top-level `entrie"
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
The committed fixture pins server=0 and cites 'index.json scopes[].totalGroups', but .archguard/query/duplicates/index.json contains only a top-level `entries` array (no scopes/totalGroups); the per-scope manifest for the same 2026-12-13T16:24:41.441Z census records server totalGroups=1 (dsh detachSession/closeOneSession), and the fresh 2026-12-19 scan records server=1 (the readRows pair). The duplicateGroups ratchet therefore sits below both the census and the live reading and cannot red on new duplication until a census re-records.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797649332436` · ts `2026-12-19T03:02:12.436Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|duplicate-ratchet-fixture-false-zero`
- 观测符号：`readDuplicateSnapshot`、`compareDuplicateGroups`、`duplicateBaselineFrom`
- 涉及文件：
- `server/shared/tests/fixtures/architecture-ratchet-duplicates.json:5`
- `server/shared/tests/architecture-ratchet.test.ts:677`
- `.archguard/query/duplicates/bcc56acf/manifest.json:11`
- `.archguard/query/duplicates/index.json:1`
- kind：`duplication-ratchet-gap`
- verdict：`confirmed`

## Requested action
Re-record the fixture from each scope's duplicates/<scopeKey>/manifest.json totalGroups (server=1, src=0, shared=0), land the raise as an explicit RECORDED CHANGE (the 0 was a measurement error, not a floor), then dedup the readRows pair and lower to 0; add a false-form test that a listed group reds.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|duplicate-ratchet-fixture-false-zero` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-19T03:02:12.436Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `duplicate-ratchet-fixture-false-zero`（routine `architecture-analysis`，runId `architecture-analysis-1797649332436`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 处置结论（2026-12-19，本任务）

- **复核（finding 为真）**：fixture `architecture-ratchet-duplicates.json` 记录 `server=0`，`source` 引用 `index.json scopes[].totalGroups` —— 该 shape 不存在；`.archguard/query/duplicates/index.json` 只有 `entries[]`，无 per-scope total。逐 scope `duplicates/<scopeKey>/manifest.json` 的 `totalGroups`：server `bcc56acf`=1、src `93e0a992`=0、shared `7911e2cb`=0；2026-12-19 新鲜扫描同为 server=1（discussion-records/liaison-store 的 `readRows` 对），src/shared 为 0。
- **已修（false zero 消除）**：fixture 重录为 `server=1 / src=0 / shared=0`，`source` 改为引用按 scope 的 manifest `totalGroups` 并注明 index 无 totals。baseline 按 AC-394 的 RECORDED CHANGE 格式把 `duplicateGroups.server` 0→1，写明「0 是测量错误，不是地板」。现在 server 新出现第 2 组即红。
- **false-form（已加）**：`(instrument-duplicates-false-form)` 断言「一个列出的 group 对 0 基线红」——错误信息为 `ratchet: duplicateGroups server 0→1 — 重复组数不得上升`，且不得降级成「可下调基线」提示；无列出 group 的负对照保持绿。
- **降到 0 的部分（已有机制在管）**：`readRows` 对的去重由并行任务 `gap-routine-architecture-analysis-dup-jsonl-row-readers-discussion-liaison` 执行（其 Touches 正是 `server/modules/discussions/discussion-records.ts`、`server/modules/liaison/liaison-store.ts` 与 `server/shared/utils` helper）。本任务不触碰这两个 store 文件，避免与并发 worker 的 worktree 冲突；该去重落地后，下一次 census 重录把 fixture/baseline 的 server 同步从 1 下调到 0，棘轮仍只降不升。
- **实跑读数**：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → `tests 10 / pass 10 / fail 0`，输出含 `[architecture-ratchet] duplicates status=evaluated server=1 src=0 shared=0` 与 false-form 的 `red: ratchet: duplicateGroups server 0→1`、`green violations=0`。`architecture-ratchet-instrument-repair.test.ts` + `architecture-ratchet-pin-freshness.test.ts` 同跑 → `tests 10 / pass 10 / fail 0`。
- **静态**：`npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx oxlint server/shared/tests/architecture-ratchet.test.ts` exit 0。
- **registry-bare-filename-scan**：worktree 无 `plugin/scripts/registry-bare-filename-scan.ts`（非 quay-shaped 树）⇒ 手工 `--check` 的 known-sample 基线红 exit 1 不是本 delta 的 bare-pin；`--scan` 读数 `0 refs / 198 carriers`，机械 fan-in 按 not-applicable 继续。
- L_G archguard duplicates: server_groups=1 src_groups=0 shared_groups=0

## Touches
- `server/shared/tests/fixtures/architecture-ratchet-duplicates.json`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/architecture-ratchet.test.ts`
- `.archguard/query/duplicates/bcc56acf/manifest.json`
- `.archguard/query/duplicates/index.json`
- `tasks/gap-routine-architecture-analysis-duplicate-ratchet-fixture-false-zero.md`