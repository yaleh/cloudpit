---
id: gap-routine-architecture-analysis-god-package-server-shared-regrowth
title: "architecture-analysis: server/shared is 21 direct .ts files / 15
  entities (98 recursive files, 769 entities, 17,482 lines, fanIn 973) — the
  done server-shared split pinned <=19 dir"
status: superseded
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

**2026-12-17T03:04:41.456Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfigapro-hZQPVK/quay-run-mfigapro/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：40aec649-e007-47b8-8808-dd67392b6e4b

## Resolution

**2026-12-20，人 yale 授权收尾 → `superseded`；不重发、不复活 worktree 里的拆分。**

- **原 finding 的前提已被后续 ratchet 重录吸收**。立案时写的是「done 的 server-shared 拆分把 `directFiles` 钉在 ≤19；`provider-conversation-search.ts`（2026-12-16）把根推回 pin 之上」。本任务 worktree 里的拆分确实做成了 19（`server/shared/*.ts | wc -l` = 19，baseline 同提交下调到 19），但它没有落地。
- **现读数（develop `00d4293ef` 树）**：
  - `git ls-tree develop:server/shared | grep -c '\.ts$'` → **21**；
  - `git show develop:server/shared/tests/architecture-ratchet.baseline.json | jq '.godPackages["server/shared"].directFiles'` → **21**（12-17/12-18 多次重录，最近一次为 `30ee022d6`）。
  - 即 develop 的 pin 与实测一致，**不存在「实测越线」**。
- **判定规则读数**：`server/shared/tests/architecture-ratchet.test.ts` 的 `compareGodPackages`（约 :608-630）只对「`directFiles` 下降但 `lines` 与 `fanOut` 都没有下降（只搬迁不算拆分）」判红；`directFiles` 回升本身不产生 violation。原 finding 描述的「over the pin」不是该棘轮会判红的状态。
- **复发检查**：`.quay/routine-findings.jsonl` 中同一 `concept_key`（`architecture-analysis|god-package-server-shared-regrowth`）在 `2026-12-17T01:57:40.140Z` 之后无新记录；12-18 的 server/shared 记录是不同 concept（`structural-hub-server-shared-fanin-2254`）。
- **为什么不重发**：把 worktree 的 19 与 baseline 19 落回 develop 会与当前的 21 记录冲撞，触发棘轮争用；而 finding 要求的「≤19 且同提交下调 pin」已不再指向任何红判据。若将来确要再拆 server/shared，应另立一个以**当前 21 为基线**的新 finding/任务。
- **未做 / 未声称**：未改 `architecture-ratchet.baseline.json`，未写 goal，未合并 worktree 的提交；本任务已勾的 AC/DoD 与 Evidence 保留为历史读数，但不足以让它以 `done` 结案——它服务的那条 finding 已不成立。
