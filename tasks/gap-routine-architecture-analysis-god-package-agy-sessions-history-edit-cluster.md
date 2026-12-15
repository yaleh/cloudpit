---
id: gap-routine-architecture-analysis-god-package-agy-sessions-history-edit-cluster
title: "architecture-analysis: Fresh archguard scope bcc56acf (generatedAt
  2026-12-15T16:24:40Z, staleness=fresh @ HEAD 230496aee7be):
  modules/providers/list/agy/sessions = 16 direct files"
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
Fresh archguard scope bcc56acf (generatedAt 2026-12-15T16:24:40Z, staleness=fresh @ HEAD 230496aee7be): modules/providers/list/agy/sessions = 16 direct files / 68 entities / fanIn 10 / fanOut 138, tripping highFanIn+highFanOut+tooManyEntities; 8 of the 16 files (7 agy-session-history-edit.* + agy-transcript-format, 1,610 LOC) form a self-contained subgraph whose only outbound imports are among themselves, and the remaining 8 files (2,079 LOC) import it one-way.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-agy-sessions-history-edit-cluster`
- 观测符号：`createAgySessionHistoryEditService`、`AgyForkProvider`、`planForkCut`、`verifyCommitted`
- 涉及文件：
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts:83`
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts:1`
- `server/modules/providers/list/agy/sessions/agy-fork.provider.ts:62`
- `server/modules/providers/list/agy/sessions/agy-transcript-format.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract agy-session-history-edit.{service,fork,formats,gate,protobuf,search,verify}.ts plus agy-transcript-format.ts into sessions/history-edit/ as a leaf (no import back into sessions/), leaving 8 direct files; AC: sessions fileCount<20 and entities<50, history-edit has zero outbound imports to its parent, and archguard package granularity still reads maxScc=1 (no new directory SCC).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-agy-sessions-history-edit-cluster` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## Disposition (re-verified and fixed, 2026-12-16)

**复核（用 finding 的同一 instrument：archguard 0.1.45 `analyze -s server --lang typescript` + `archguard_detect_god_packages` 默认阈值 minFanIn 5 / minFanOut 20 / minFiles 20 / minEntities 50，在任务 worktree 上重跑）：**

- `modules/providers/list/agy/sessions` = fanIn 10、fanOut 138、fileCount 16、entityCount 68，reasons=`[highFanIn,highFanOut,tooManyEntities]` —— 与 finding 的四个数字逐项一致，finding 仍然成立（fileCount 16 本身低于 minFiles 20，finding 正文也只点名 entities 超限）。
- 子图核对：8 个待迁文件（7 个 `agy-session-history-edit.*` + `agy-transcript-format.ts`，1,610 LOC）除彼此外只 import node builtins / better-sqlite3 / `server/shared/**`；其余 8 个文件（2,079 LOC）单向 import 该子图。

**处置：按 requested action 迁出为叶子子包（不是档案化，也不是「已注意到」）。** `git mv` 把 8 个文件移入 `server/modules/providers/list/agy/sessions/history-edit/`，并把全部消费者（sessions 包内 5 个文件、`agy-conversation-search.provider.ts`、11 个 provider 测试/夹具、e2e 支撑文件）的 import 指向新路径。迁移后子包对父包的出边为 0（只 import node builtins / better-sqlite3 / `server/shared/**`）；父包只单向 import 子包。

| 包（archguard package） | 拆分前 | 拆分后 |
| --- | --- | --- |
| `modules/providers/list/agy/sessions` | 16 files / 68 entities（fanIn 10 / fanOut 138） | 8 files / 26 entities（fanIn 4 / fanOut 116） |
| `modules/providers/list/agy/sessions/history-edit` | —（不存在） | 8 files / 42 entities（fanIn 42 / fanOut 58） |

- **size AC（实跑读数）：** sessions fileCount 8 (< 20)、entityCount 26 (< 50)；新子包 history-edit 8 files / 42 entities，同样在阈值内。拆分前 sessions 为 16 / 68。
- **叶子 AC：** history-edit 的 8 个文件没有任何一条 import 指回父包 `sessions/`（`grep` 逐文件核对＋archguard 包级边方向核对：父包 → 子包单向）。新子包已按 AC-394 (c) 的 recorded-change 逃生口登记进 `directoryManifest`/`MANIFEST_PIN` 与 AC-455 的 `GATE_DIRECTORY_PIN`，`nodeCount` 130 → 131。
- **maxScc AC：** archguard `archguard_detect_cycles`（package granularity）= `evaluated=true, cycles=[], maxScc=1`；AC-394 目录图 `sccs=[]`（G1/G2/G3 均为空 pin），未新增任何目录 SCC。
- **⚠ 口径说明（诚实读数）：** fanOut/fanIn 是 archguard 的**实体关系**跨包计数，把一个目录切开只会把原本同包内的调用变成跨包关系，因此 `highFanOut` 仍会点名 sessions（116，拆分前 138 已下降）与 history-edit（58）；这不是本实现可转绿的维度，requested action 的 AC 也只点名 fileCount/entities/maxScc。相对体量维度（files 16→8、entities 68→26）是被真实修掉的。
- **探针只立案不执行：** finding 的复核、迁移与验证全部由派发链（worker 会话）执行，例程未代跑。

## ADR-007 dark-axis record
- L_D phase-declare: docLines=0 codeLines=114 ratio=0 verdict=PASS
- L_G archguard: packageCycles=0 maxScc=1 (before maxScc=1), directorySccGroups=0 (pinned G1=0,G2=0,G3=0), newSccGroups=0

## Evidence
- 复核（拆分前，同一 worktree）：`node <archguard>/dist/cli/index.js analyze -s server --lang typescript -f json --work-dir .archguard` + MCP `archguard_detect_god_packages` → `modules/providers/list/agy/sessions` `{fanIn:10, fanOut:138, fileCount:16, entityCount:68, reasons:[highFanIn,highFanOut,tooManyEntities]}`。
- 拆分后同一 instrument：`sessions` `{fanIn:4, fanOut:116, fileCount:8, entityCount:26, reasons:[highFanOut]}`；`sessions/history-edit` `{fanIn:42, fanOut:58, fileCount:8, entityCount:42, reasons:[highFanIn,highFanOut]}`。
- 包粒度环：MCP `archguard_detect_cycles {outputScope:"package"}` → `{evaluated:true, cycles:[], maxScc:1}`。
- 叶子核对：`grep` 证明 `history-edit/*.ts` 的 import 只有 node builtins、better-sqlite3、`@/shared/**` 与彼此，无一条指向 `sessions/` 父包。
- 结构棘轮：`TSX_TSCONFIG_PATH=server/tsconfig.json node --import tsx --test server/shared/tests/server-import-cycle-budget.test.ts` → 16 pass / 0 fail（`sccs=[]`，manifest 131）；`cloudpit-goal-exit-gate.test.ts` → 3 pass / 0 fail（measured=131 frozen=132 extra=[] missing=["modules/database/repositories"]）；`architecture-ratchet.test.ts` → 9 pass / 0 fail（lineBudget total=313994 不变，`agy-session-history-edit.fork.ts` 的 293 行 census 条目按新路径重键；top-10 godPackages pin 全部保持）。
- agy 测试：9 个文件（session-history-edit / -recovery / private-store-fork / private-store-rewrite-core / fork-provider / read-facets / transcript-thinking / direct-edit-send / edit-first-message）72 pass / 0 fail；`agy-fork-retired-acp-session-fork.test.ts` 2 pass；`agy-fork-real-app-acceptance.test.ts` 2 pass / 1 not-evaluated（`AGY_FORK_ACCEPTANCE=1` 才启动真机验收，非本拆分判据）。
- 静态门：`npx tsc --noEmit -p server/tsconfig.json` → 0 error；`npx oxlint` 对全部改动文件 → exit 0（仅仓库既有 warning）。
- `git merge --no-edit develop` → clean（ort），无冲突。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-agy-sessions-history-edit-cluster`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过（复核读数、拆分后两个包的 archguard 读数、包粒度 maxScc=1、AC-394/AC-455/architecture-ratchet 三条棘轮、agy 测试、tsc、lint 均见 Evidence）
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.service.ts`
- `server/modules/providers/list/agy/sessions/agy-session-history-edit.fork.ts`
- `server/modules/providers/list/agy/sessions/agy-fork.provider.ts`
- `server/modules/providers/list/agy/sessions/agy-transcript-format.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.service.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.fork.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.formats.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.gate.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.protobuf.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.search.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-session-history-edit.verify.ts`
- `server/modules/providers/list/agy/sessions/history-edit/agy-transcript-format.ts`
- `server/modules/providers/list/agy/agy-conversation-search.provider.ts`
- `server/modules/providers/list/agy/sessions/agy-fork-anchors.ts`
- `server/modules/providers/list/agy/sessions/agy-private-store-fork.ts`
- `server/modules/providers/list/agy/sessions/agy-sessions.provider.ts`
- `server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts`
- `server/modules/providers/list/agy/sessions/agy-transcript-reader.ts`
- `server/modules/providers/tests/agy-direct-edit-send.test.ts`
- `server/modules/providers/tests/agy-edit-first-message.test.ts`
- `server/modules/providers/tests/agy-fork-provider.test.ts`
- `server/modules/providers/tests/agy-fork-real-app-acceptance.test.ts`
- `server/modules/providers/tests/agy-private-store-fork.test.ts`
- `server/modules/providers/tests/agy-private-store-rewrite-core.test.ts`
- `server/modules/providers/tests/agy-read-facets.test.ts`
- `server/modules/providers/tests/agy-session-history-edit-recovery.test.ts`
- `server/modules/providers/tests/agy-session-history-edit.fixtures.ts`
- `server/modules/providers/tests/agy-session-history-edit.test.ts`
- `server/modules/providers/tests/agy-transcript-thinking.test.ts`
- `e2e/support/agy-direct-edit-samples.mjs`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `tasks/gap-routine-architecture-analysis-god-package-agy-sessions-history-edit-cluster.md`

## Blocker

**2026-12-15T20:06:00.172Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M scripts/task-history-provider.mjs
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/inference-types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-client.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-protocols.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/inference-settings.test.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/llm-client.test.ts
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
fan-in-ff-merge:    M src/modules/quay/TaskHistoryReport.tsx
fan-in-ff-merge:    M src/modules/quay/tests/taskHistoryReport.test.tsx
fan-in-ff-merge:   ?? shared/task-history/extract-json.js
fan-in-ff-merge:   ?? shared/task-history/response-shapes.js
- run_id：wk-prod-anchor
- session_id：f8fa0e78-a4ce-49aa-9a7d-ca729d34cd96

## Needs-Human

**执行 2026-12-15T20:06:01.425Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M scripts/task-history-provider.mjs
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/inference-types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-client.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-protocols.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/inference-settings.test.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/llm-client.test.ts
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
fan-in-ff-merge:    M src/modules/quay/TaskHistoryReport.tsx
fan-in-ff-merge:    M src/modules/quay/tests/taskHistoryReport.test.tsx
fan-in-ff-merge:   ?? shared/task-history/extract-json.js
fan-in-ff-merge:   ?? shared/task-history/response-shapes.js
- run_id：wk-prod-anchor
- session_id：f8fa0e78-a4ce-49aa-9a7d-ca729d34cd96
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-routine-architecture-analysis-god-package-agy-sessions-history-edit-cluster-wk-prod-anchor.log
