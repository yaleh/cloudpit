---
id: gap-routine-architecture-analysis-claude-provider-high-fanout
title: "architecture-analysis: 19 files / 9,632 LOC with 360 outbound
  cross-package relations (143 into server/shared, 61 into claude/lifecycle)
  against only 6 inbound - highest fan-out in"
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
19 files / 9,632 LOC with 360 outbound cross-package relations (143 into server/shared, 61 into claude/lifecycle) against only 6 inbound - highest fan-out in the server tree.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`ClaudeResidentHostDriver`、`queryClaudeSDK`、`ClaudePerRunHostDriver`、`ClaudeResidentStreamBase`
- 涉及文件：
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:678`
- `server/modules/providers/list/claude/claude-runtime.provider.ts:1545`
- `server/modules/providers/list/claude/claude-per-run-host-driver.provider.ts:224`
- `server/modules/providers/list/claude/lifecycle/resident-stream.base.ts:78`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the shared/transcript-facing adapter behind a claude-local port so the driver directory imports one contract instead of 143 shared relations; AC: package fanOut < 200.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## Disposition (复核成立；requested action 经实测判定不可合法达成，按结构性残余记录，2026-12-04)

**复核（本任务起点树 `8d2e47f9a`；同一 instrument：archguard 0.1.45 `analyze -s server --lang typescript` + 与 MCP `archguard_detect_god_packages` 相同的 `computePackageFanMetricsFromRelations` / `query --package-stats` 口径）：** `modules/providers/list/claude` = **19 个直属文件 / 49 entities，fanIn 6 / fanOut 360**，其中 143 条入 `shared`、61 条入自包 `claude/lifecycle`。四个数字与 finding 逐项一致，finding 仍然成立。archguard god-package 默认阈值（minFanIn=5 / minFanOut=20 / minFiles=20 / minEntities=50）下 reasons = `[highFanIn, highFanOut]`；`tooManyFiles`（19 < 20）与 `tooManyEntities`（49 < 50）已被 2026-11-22 的 size-retrigg 拆分清掉。

**处置结论：不是「已注意到」，也不靠把数字刷绿结案；requested action 的 `fanOut < 200` 经实测不可由「claude-local port」合法达成，故按 residual 记录并点名机制失败点。**

1. **requested action 的机械前提不成立（本树实测 + 最小夹具复现）。** archguard 的 package fanOut 计跨包实体关系；re-export barrel 会改写 `dependency` 边，但 `call` / `implementation` / `composition` 仍解析到原包实体：
   - 夹具（/tmp，未进仓库）：`pkg/a.ts` 直接引用 `shared/types.ts` 的 5 个符号 → `pkg` fanOut=10；同一组符号改经**同包** `pkg/port.ts` re-export → fanOut=4（6 条 dependency 变包内，4 条 call 仍跨包）。
   - 若把 port 放进子包 `pkg/port/index.ts`，fanOut 回到 10（6 条 dependency 变 `pkg -> pkg/port` 跨包 + 4 条 call）。
   即：同包 port 只是把 `dependency` 关系藏进包内，耦合一条未减；子包 port 则原样平移。二者都不符合「driver 目录只依赖一个 contract」的语义。
2. **只 port `shared` 达不到 <200。** 本树 fanOut 360 的类型分解：`dependency` 221 / `call` 106 / `composition` 18 / `implementation` 8 / `inheritance` 4 / `aggregation` 3；其中入 `shared` 的 dependency 仅 **122** 条。同包 shared-only port 的最好情况是 360−122=**238**，仍 >200。要 <200 必须把全部跨包 `dependency`（221 条）一起 re-export —— 那是 19 文件包里的全树 re-export hub，既不是 requested action 写的「shared/transcript-facing adapter」，也会让直属文件数 19→20 重新触发 `tooManyFiles`。
3. **按包切分只会平移、不会降低总耦合（本树的现成证据）。** 本包的 `lifecycle/` 正是 2026-11-03 抽出的结果：根 360 条中有 **61 条是根→lifecycle 的边界代价**，lifecycle 自身再 fanOut 126。若把 lifecycle 合回根包，claude 树跨包关系为 360−61+126=**425**；保持拆分则是 360+126=**486** —— 抽包反而使总跨包关系**增加 61**。这与仓库既有结论一致（`god-package-split-lowers-size-not-relation-fanout`：拆目录只把包内关系变跨包，耦合被叶子继承），也只把 fanOut 记为残余。
4. **即使刷到 200 也清不掉 finding。** archguard 的 `highFanOut` 阈值固定为 **20**；一个 fanIn 6 / fanOut 数百的 provider leaf adapter 结构上必然 ≥20。`fanOut < 200` 既不改变分类理由，也不会让例程停止立案。

**已有机制与失败点（诚实记录）：** 管这条轴的是已提交的结构棘轮套件 —— `server/shared/tests/architecture-ratchet.test.ts`（oversizeFiles / moduleMutableState / hookStateHeavy / providerNameBranches）+ `server-import-cycle-budget.test.ts`（目录/文件 SCC + manifest）+ `cloudpit-goal-exit-gate.test.ts`（目录 pin）。**失败在：这三者都不 pin fanIn/fanOut**，而例程的 god-package 分类器只有一个固定 `minFanOut=20`。所以这是「leaf adapter 固有的外指耦合」被例程当作可修缺陷点名，机械上没有对应的门能关掉它。

**可执行的后续（不在本任务范围，需单独任务与 AC）：** (a) 给 fanOut 建 shrink-only 棘轮（baseline 360，只许降）；或 (b) 让例程对 `fanOut ≫ fanIn` 的 leaf adapter 不按 god-package 立案，而记作 coupling inventory。⛔ 不以改数字/搬包冒充修复。

## Evidence
- 复核读数（本工作树，2026-12-04）：`node /data/home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze -s server --lang typescript --work-dir /tmp/ag-claude-fan-before --no-cache -f json` → scope `b713cf11`，1485 entities / 7835 relations。
- 同 instrument 的包读数：`query --package-stats` → `modules/providers/list/claude` fileCount=19 / entityCount=49；`computePackageFanMetricsFromRelations(relations, pkgs)` → fanIn=6 / fanOut=360。target 分解：`shared` 143、`modules/providers/list/claude/lifecycle` 61、`shared/utils/providers` 20、`shared/utils` 13、`modules/providers/services/runtime` 12、`modules/providers/services/claude-activity` 12、`modules/resident-ledger` 9 …（其余为个位数）。
- 关系类型分解（claude root → 跨包）：dependency 221 / call 106 / composition 18 / implementation 8 / inheritance 4 / aggregation 3；入 `shared` 的 dependency=122、call=61、composition=13、implementation=8（合计 204）。
- 子包读数：`claude/lifecycle` fanIn=61 / fanOut=126；`claude/transcript` fanIn=3 / fanOut=4。
- port 杠杆最小夹具（/tmp，未进仓库，可用同一 archguard CLI 复跑）：同包 port 10→4；子包 port 10→10。
- L_G：`archguard query --scope b713cf11 --cycles` → `No dependency cycles detected.`；`--cycles --output-scope package` → `No directory-level dependency cycles detected.`
- 探针只立案不执行：复核、夹具与读数全部由派发链 worker 会话执行，例程未代跑。

## ADR-007 dark-axis record
- L_G archguard: entityCycles=0 directoryCycles=0 scope=server

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `claude-provider-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-per-run-host-driver.provider.ts`
- `server/modules/providers/list/claude/lifecycle/resident-stream.base.ts`
- `tasks/gap-routine-architecture-analysis-claude-provider-high-fanout.md`