---
id: gap-routine-architecture-analysis-dup-claude-activity-readrecord-trio
title: "architecture-analysis: Loose-threshold group 3f8985381b34f68a (45 tokens
  / 3 statements / 6 lines, 12 savable lines) holds three byte-identical
  readRecord guards in one package, an"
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
Loose-threshold group 3f8985381b34f68a (45 tokens / 3 statements / 6 lines, 12 savable lines) holds three byte-identical readRecord guards in one package, and the architecture ratchet's smallHelperCopies name set is only isRecord/errorMessage/messageOf/describeError/expandHome so this helper shape grows unmeasured.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796644427473` · ts `2026-12-07T11:53:47.473Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readRecord`
- 涉及文件：
- `server/modules/providers/services/claude-activity/claude-activity-schedules.service.ts:173`
- `server/modules/providers/services/claude-activity/claude-activity-task-reducer.service.ts:253`
- `server/modules/providers/services/claude-activity/claude-turn-phase.service.ts:100`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Hoist one readRecord into a zero-import leaf in the package (e.g. claude-activity-record.ts) and import it from the three services; AC: exactly one `function readRecord` remains under server/modules/providers/services/claude-activity, group 3f8985381b34f68a disappears from a loose-threshold detectDuplicates, claude-activity/provider tests are green, and npm run typecheck exits 0.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-07T11:53:47.473Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-claude-activity-readrecord-trio`（routine `architecture-analysis`，runId `architecture-analysis-1796644427473`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence（2026-12-07，派发链 worker 实跑）

修复：新增零 import 叶子 `server/modules/providers/services/claude-activity/claude-activity-record.ts`（仅 `export function readRecord`），三个服务改为 `import { readRecord } from './claude-activity-record.js'` 并删除各自本地定义。

- L_D archguard: duplicateGroups=0
- 复现口径：`detectDuplicates(<repo>, ['server/modules/providers/services/claude-activity'], {minStatements:3, minTokens:20, includeTests:false})`
  - BEFORE（develop c1bcefe34）：groupCount=1，hash `3f8985381b34f68a`，tokenCount=45/statementCount=3/lineCount=6/savableLines=12，members 行号与 finding 逐字一致（schedules:173 / task-reducer:253 / turn-phase:100）
  - AFTER（本 worktree）：groupCount=0，目标 hash 消失
- 正控（证明扫描非空转）：同阈值扫 `['server']` → scannedFiles=707、scannedFunctions=7929、groupCount=21，目标 hash 不在其中
- `grep -rn "function readRecord" server/modules/providers/services/claude-activity/ | wc -l` → 1（仅 `claude-activity-record.ts:12`）
- 三处导入：`claude-activity-schedules.service.ts:1`、`claude-activity-task-reducer.service.ts:1`、`claude-turn-phase.service.ts:2`
- 测试：`tsx --tsconfig server/tsconfig.json --test claude-activity-schedules.test.ts claude-activity-task-reducer.test.ts claude-turn-phase.test.ts` → tests 39 / pass 39 / fail 0
- 结构棘轮：`tsx --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` → 20 pass / 0 fail（新叶子零出边，file graph 707 文件、无新增 SCC）
- `npm run typecheck` → exit 0；`oxlint server/modules/providers/services/claude-activity/` → exit 0（无 warning）

处置结论：**已修掉**。同 subject 的前两条历史 finding（2026-11-25 `dup-claude-activity-read-record`、2026-12-01 `dup-read-record-claude-activity-three`）未被立案成 OPEN 任务，故 file-gate 的 dedup（只与 OPEN 比对）没有抑制本轮复发；2026-12-01 建议的「import readObjectRecord from '@/shared/utils.js'」与本包「零文件系统/进程/网络依赖」不变式冲突，本轮改用包内零 import 叶子落地。

残留（机制项，不在本任务 Requested action 的 AC 内）：结构棘轮 `smallHelperCopies` 的名称集仍为 isRecord/errorMessage/messageOf/describeError/expandHome，未含 readRecord；扩展该棘轮需要改 `server/shared/tests/architecture-ratchet.test.ts` 并上调 baseline，属独立任务。

## Touches
- `server/modules/providers/services/claude-activity/claude-activity-record.ts`
- `server/modules/providers/services/claude-activity/claude-activity-schedules.service.ts`
- `server/modules/providers/services/claude-activity/claude-activity-task-reducer.service.ts`
- `server/modules/providers/services/claude-activity/claude-turn-phase.service.ts`
- `tasks/gap-routine-architecture-analysis-dup-claude-activity-readrecord-trio.md`