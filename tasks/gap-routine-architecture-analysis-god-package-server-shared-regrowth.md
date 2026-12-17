---
id: gap-routine-architecture-analysis-god-package-server-shared-regrowth
title: "architecture-analysis: server/shared is 21 direct .ts files / 15
  entities (98 recursive files, 769 entities, 17,482 lines, fanIn 973) — the
  done server-shared split pinned <=19 dir"
status: needs-human
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
server/shared is 21 direct .ts files / 15 entities (98 recursive files, 769 entities, 17,482 lines, fanIn 973) — the done server-shared split pinned <=19 direct files and provider-conversation-search.ts (added 2026-12-16) pushed the root back over the pin.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797472660140` · ts `2026-12-17T01:57:40.140Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-server-shared-regrowth`
- 观测符号：`providerSessionSummaryText`、`readProviderConversationSearch`、`createBoundedApprovalLedger`、`createImportGraph`
- 涉及文件：
- `server/shared/provider-conversation-search.ts:29`
- `server/shared/import-graph.ts:1`
- `server/shared/bounded-approval-ledger.ts:1`
- `server/shared/index.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Move provider-conversation-search.ts and the newest root leaf(s) into the existing server/shared ports/ or messages/ subpackages; AC: direct .ts file count under server/shared <=19, fanIn recorded as residual (not claimed reducible), and the architecture-ratchet godPackages entry for server/shared is lowered in the same commit.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-server-shared-regrowth` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-17T01:57:40.140Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-shared-regrowth`（routine `architecture-analysis`，runId `architecture-analysis-1797472660140`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence

复核与处置（2026-12-17，worker 派发链执行；⛔ 非例程代跑）：

- 复核：本任务分支上 `architecture-ratchet.test.ts` 的 `measureGodPackages`（唯一扫描器）实测 `server/shared direct=21 files=98 lines=17482 entities=769 fanOut=5 fanIn=973`，与 finding 的 21 个根级 .ts 文件一致。
- 处置 A：`server/shared/provider-conversation-search.ts` 搬入既有 `server/shared/messages/`；4 个消费者（providers/list/{agy,claude,codex}、providers/services/sessions）改为 `@/shared/messages/provider-conversation-search.js`。
- 处置 B：根叶子 `server/shared/composition.ts` 搬入既有 `server/shared/ports/`；`server/main.ts` 与 `composition-root-module-registration.test.ts` 改为 `@/shared/ports/composition.js`（源码文本读取路径同步）。
- 处置后读数：`server/shared direct=19 files=98 lines=17482 entities=769 fanOut=5 fanIn=973`；`ls server/shared/*.ts | wc -l` = 19（<=19，回到 archguard tooManyFiles floor 20 之下）。
- 棘轮下调：同提交把 `server/shared/tests/architecture-ratchet.baseline.json` 的 `godPackages["server/shared"].directFiles` 20 -> 19；未上调任何读数（lines/entities/fanOut/fanIn 保持原 pin）。
- fanIn 残余：973 是递归 fanIn 读数，目录内搬迁不改变 relation 口径；本任务如实记录为残余，⛔ 不声称 fanIn 可借拆目录降低。
- L_G server-import-cycle-budget: cycles=0 (files=953, staticEdges=3875, dynamicEdges=8) —— 合并 develop `ceea94ab` 后重量；机制读数 cycles=0 不变（先前 950/3868/7）。
- 验证读数：`npx tsx --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts` 9/9 pass（`(instrument-godPackages)` 绿）；`composition-root-module-registration.test.ts` 3/3 pass；`server-import-cycle-budget.test.ts` 16/16 pass（`sccs=[]`）；`npx tsc --noEmit -p server/tsconfig.json` exit 0。

本轮续做复核（2026-12-17 合并 develop 后重测；⛔ 未改任何无关测试）：

- `ls server/shared/*.ts | wc -l` = 19；`architecture-ratchet.test.ts` 9/9 pass（`server/shared direct=19 files=98 lines=17482 entities=769 fanOut=5 fanIn=978`，fanIn 因 develop 新增消费者 973→978，仍属残余）；`composition-root-module-registration.test.ts` 3/3 pass；`server-import-cycle-budget.test.ts` 16/16 pass（`sccs=[]`）；`npx tsc --noEmit -p server/tsconfig.json` exit 0。anti-drift：9 个实际改动文件全部在 `## Touches` 内。
- 套件红与 delta 无关（已复核，非本任务引起）：上一轮 suite 红的 5 个文件 = develop 基线红集本身（`.quay/develop-red-set.json`，develop `ceea94ab`，`nonCleanSince=2026-12-16T08:36:47`，`consecutiveNonClean=23`）。同轮 develop 基线重跑日志 `.quay/fan-in-suite-gap-routine-architecture-analysis-god-package-server-quay-task-history-regrowth~wk-prod-anchor~baseline-1797475591923-610170.log` 逐条复现同一批红与同一 failure 文本（仅隔离 HOME 临时路径不同）：session-filter-realdata / fleet-cli-contracts / session-rename-writeback / voice-realtime-omission-fill-params-source / session-synchronizer-exclusions。机械 delta-relatedness 判定全部 UNRELATED，且 5 个测试均不 import 本任务搬迁的两个模块。
- 死集扫描（registry-bare-filename-scan）：本 worktree 非 quay-shaped（无 `plugin/` carrier、canary sample 缺失）⇒ `--check` exit 1，`--check-delta develop` 报 "collector or the script universe is broken, not 'no such ref'"（`refs=0`）。判定 not-evaluated / not-applicable，⛔ 不造 carrier。

## Touches
- `server/shared/messages/provider-conversation-search.ts` (moved here)
- `server/shared/ports/composition.ts` (moved here)
- `server/shared/provider-conversation-search.ts` (moved out; rename source)
- `server/shared/composition.ts` (moved out; rename source)
- `server/main.ts`
- `server/modules/providers/list/agy/agy-conversation-search.provider.ts`
- `server/modules/providers/list/claude/claude-conversation-search.provider.ts`
- `server/modules/providers/list/codex/codex-conversation-search.provider.ts`
- `server/modules/providers/services/sessions/session-conversations-search.service.ts`
- `server/shared/tests/composition-root-module-registration.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/import-graph.ts`
- `server/shared/bounded-approval-ledger.ts`
- `server/shared/index.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-shared-regrowth.md`

## Blocker

**待外部（needs-human）— 2026-12-17：本任务自身处置已完成（AC/DoD 全绿、direct=19、ratchet 下调、typecheck 绿），落地被仓库外的 develop 基线红集与损坏的自动立案挡住，纯退出会被同一签名无限重派，故按共享教训 `baseline-a-b-changed-assertion-can-be-empty-marker-artifact` §5 主动 park。**

- 缺什么（绝对路径，隔离 suite HOME 未 seed）：`/home/yale/.cloudcli/auth.db`、`/home/yale/.quay-fleet/bin/quay-fleet`、`/home/yale/.cloudcli/voice-realtime-log/`。plugin 的 `provisionSuiteHome` 的 `SUITE_HOME_SEED_FILES` 只播种 provider 凭据（`.codex/auth.json`、`.claude/.credentials.json`、`.claude/settings.json`、`.claude.json`），不播种上述三项 ⇒ 隔离 HOME 下 4 个测试恒红。
- 红在 develop 且与本任务 Touches 无交集：develop 基线重跑（日志 `.quay/fan-in-suite-…quay-task-history-regrowth~…~baseline-1797475591923-610170.log`）逐条复现同一 5 个文件；`git diff --stat develop..HEAD -- <file>` 为空；5 个测试均不 import 本任务搬迁的模块。
- develop-red-set 状态：`develop=ceea94ab`、`state=reds`、`nonCleanSince=2026-12-16T08:36:47`、`consecutiveNonClean=23`、`ageMinutes≈1096`，`crossed=true`。
- 为何机械 fan-in 恒判 `changed-assertion`：`compareFailureSignatures` 用 `file\0text` 精确比对；上述失败文本内嵌每轮不同的隔离 HOME 临时路径（任务侧 `/tmp/quay-suite-*/quay-run-*/home`，基线侧 `/tmp/quay-fanin-rerun-home-*`）⇒ 4 个非空断言签名恒不相等；`session-synchronizer-exclusions` 的 `Expected values to be strictly equal:` 同理。确定性，重退无用。
- 自动修复为何没发生：`--develop-red-reading` 的 `action=filing-failed`，原因 `Cannot find module '/data/home/yale/work/claudecodeui/packages/quay-native/bin/quay-native.ts'`（本工作区无 `packages/` 目录）⇒ 阈值已越线但修复任务立不起来。
- 解锁条件：修复 develop 基线（让 5 个测试在隔离 HOME 下转绿：补 seed 或加缺资源 skip 守卫），并修复 develop-red-set 自动立案（补 `packages/quay-native` 入口）；之后对根本任务 `recover-dispatch`（needs-human→ready）即可正常 fan-in 落地。本任务分支已就绪（9 文件 delta，全部在 Touches 内）。