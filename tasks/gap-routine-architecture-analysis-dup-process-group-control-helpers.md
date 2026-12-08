---
id: gap-routine-architecture-analysis-dup-process-group-control-helpers
title: "architecture-analysis: archguard 0.1.45 detect_duplicates (server scope
  bcc56acf, 2026-12-08) returns three byte-identical clone groups — dba3623a (60
  tok), cc1271a9 (92 tok), 139e"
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
archguard 0.1.45 detect_duplicates (server scope bcc56acf, 2026-12-08) returns three byte-identical clone groups — dba3623a (60 tok), cc1271a9 (92 tok), 139e973f (90 tok) — the same kill(-pid,0) probe, group signal and bounded-poll helpers duplicated verbatim in the agy ACP and codex app-server wrappers.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`isGroupAlive`、`signalGroup`、`waitForGroupEmpty`
- 涉及文件：
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:93`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:108`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts:126`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:101`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:116`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts:134`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract the three helpers into one shared process-group module under server/modules/providers/shared and import from both wrappers; AC: exactly one declaration of each name and both wrappers' existing process-lifecycle tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-process-group-control-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
- 复核（修复前）：两个 wrapper 各自逐字持有 `isGroupAlive` / `signalGroup` / `waitForGroupEmpty`（commit b69dbc2a2^ 的 `agy-acp-process.ts:91-136`、`codex-app-server-process.ts:99-144`），与 archguard 三组 clone 一一对应。
- 修复：新模块 `server/modules/providers/shared/base/process-group-control.ts`（144 行）是唯一声明处，并把 TERM→grace→KILL→bounded-wait 的 `stopProcessGroup` 一并收进来；两个 wrapper 改为 `createProcessGroupControl(pid, child)` + `stopProcessGroup(control, options)`。
- 单一声明读数：`grep -rn "const isGroupAlive\|const signalGroup\|const waitForGroupEmpty" --include=*.ts server` → 3 行，全部在 `server/modules/providers/shared/base/process-group-control.ts`（两个 wrapper 只解构 `isGroupAlive`）。
- 生命周期判据：`tsx --test server/modules/providers/tests/codex-app-server-process.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` → tests 10 / pass 10 / fail 0（含 codex (a) 孙进程随组消失、(b) SIGKILL 升级、(c) 裸 kill 负对照、(d) 真实打包 CLI 无残留，以及 agy (b) close 后组为空 / (f) 真实 fake 进程）。
- 架构判据：`server/shared/tests/server-import-cycle-budget.test.ts` → 14 pass / 0 fail；目录读数 `files=741 staticEdges=2975 dynamicEdges=4 sccs=[]`，`manifest=114 dirs, measured nodes=113, new directories []`；`cloudpit-goal-exit-gate.test.ts` → 3 pass（frozen=116 ratchet=116）。
- 类型：`tsc --noEmit -p server/tsconfig.json` → EXIT=0。
- 放置说明：第一版放在 `server/modules/providers/shared/process-group/`，被 `server-import-cycle-budget` 的新目录叶子规则判红（新目录不得有来自其他 `server/modules/**` 目录的入边）。改为既有 manifest 目录 `server/modules/providers/shared/base/` 后该判据全绿——机制按设计拦下了新目录，而不是绕开。
- L_G server-import-cycle-budget: cycles=0 (files=741, dirs=114, sccs=[])

## Touches
- `server/modules/providers/shared/base/process-group-control.ts`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts`
- `server/modules/providers/list/codex/app-server/codex-app-server-process.ts`
- `tasks/gap-routine-architecture-analysis-dup-process-group-control-helpers.md`

## Blocker

**2026-12-08T12:17:26.210Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge:    M server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- run_id：wk-prod-anchor
- session_id：417b0087-0f7e-4c34-9628-9fe0e693cb2e
