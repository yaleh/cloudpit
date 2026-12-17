---
id: gap-ac503-gate-path-table-stale-after-quay-history-extraction
title: "AC-503 gate path table is stale after the quay-history extraction: `--ac
  AC-503` reports not-evaluated because four hard-coded presentation paths still
  point at server/modules/quay and the old frontend contract"
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-503
---
## Proposal

**直接测量（2026-12-18，develop `2aadc84d5`）**：`node scripts/task-history-goal-gate.mjs --ac AC-503 --json` → `exit=1`、`status="not-evaluated"`，`reasons` 逐字为：

```
missing server/modules/quay/task-history-report.service.ts
missing server/modules/quay/task-history-report.routes.ts
missing src/modules/quay/taskHistoryReport.ts
missing server/modules/quay/tests/task-history-report.test.ts
```

**机制（代码级定位，非猜测）**：`scripts/task-history-goal-gate.mjs` 的 AC-503 阶段用一张硬编码路径表（`PRESENTATION_SERVICE` / `PRESENTATION_ROUTE` / `PRESENTATION_CONTRACT` / `PRESENTATION_SERVER_TEST`，第 72–76 行）判断「UI 源 / 服务 / 路由 / 真实浏览器判据 / 聚焦服务测试是否齐全」。两个已落地提交把被检查的文件搬走了，却没有同步这张表：

- `a1b2490ee refactor(quay): extract task-history family into quay-history package`：8 个 `task-history-report.*` 文件逐字 `git mv` 到 `server/modules/quay-history/`，三个测试文件到 `server/modules/quay-history/tests/`；
- `a31f8cfc4 fix(quay): disambiguate the task-history report module for case-insensitive filesystems`：`src/modules/quay/taskHistoryReport.ts` 改名为 `taskHistoryReportModel.ts`。

两个新位置都存在，且聚焦服务测试在新路径上本轮直跑为 `10 pass / 0 fail`。所以这不是实现缺失，而是 **probe 路径表未随搬迁 sweep**：门按「artifact 缺失」fail-closed，把仍然完好的展示面判成 not-evaluated。这正是 `split-must-sweep-hard-coded-probe-path-tables` 记录的失效模式。

**为什么早先的修复没有兜住**：THSR-004（`status: done`，`goal_ac: AC-503`）当年只让门在**当时的**路径上绿；`a1b2490ee` / `a31f8cfc4` 之后没有任何任务重跑 AC-503 判据，也没有任何测试钉住「门的路径表必须解析到真实文件」。`scripts/task-history-report.test.mjs` 的 AC-503 臂（`goal gate AC-503 passes against the committed presentation evidence`）现在也因此变红——它跑同一个门。

<!-- dedup-ref --> **去重读数（立案时实测）**：`grep -rn "^goal_ac: AC-503" tasks/*.md` 只命中 `tasks/THSR-004.md`（`status: done`）；在飞扫描（todo / ready / needs-human 且认领 **AC-503**）0 命中。按 file-task 的 2a：`done` 只代表「已合并」，对现在仍为假的判据它是「旧修复没兜住」的证据，故新立案而非重复。**并发同机制任务**：`gap-task-history-gate-stale-presentation-paths`（`ready`，`goal_ac: AC-500`）在同一窗口（03:25:15，早于本任务 23 秒）也把同一张路径表列为修复面，但它认领的是 AC-500 聚合判据，且其 DoD 明确「no evidence regeneration」；本任务承载 AC-503 判据并额外重录 `docs/evidence/THSR-004/goal-gate.json`。二者 Touches 重叠于 `scripts/task-history-goal-gate.mjs`，调度器会串行化；若对端先落地，本任务退化为「重跑门 + 重录证据」的验证轮（对端 DoD 明确不做），不重复实现。`task-granularity-advice.js` 立案时 → `peers: []`、`mentions: []`（对端任务在 advice 之后落盘）。

**范围（只做让判据重新为真）**：把四个常量指向搬迁后的真实路径——`server/modules/quay-history/task-history-report.service.ts`、`server/modules/quay-history/task-history-report.routes.ts`、`src/modules/quay/taskHistoryReportModel.ts`、`server/modules/quay-history/tests/task-history-report.test.ts`——重跑门，并把刷新后的 `docs/evidence/THSR-004/goal-gate.json` 一并提交。不改展示实现、不改门判据语义、不放宽 fail-closed。

## Plan

1. 在 `scripts/task-history-goal-gate.mjs` 更新上述四个路径常量（只改路径，不改阶段逻辑）。
2. 直跑 `node scripts/task-history-goal-gate.mjs --ac AC-503 --json`，确认 `status="supported"`、`supported=true`、`reasons=[]`、`evidence.reportStates=["fresh","failed","stale"]`，聚焦服务测试在新路径 10/10。
3. 负控：临时把任一常量指向不存在的文件，门必须 `exit=1` 且 `status="not-evaluated"` 并点名缺失路径；恢复后 `exit=0`（证明 fail-closed 未被放宽）。
4. 用 `--out docs/evidence/THSR-004/goal-gate.json` 重录证据，确认文件内无 worktree 绝对路径、无 tmp 路径。
5. 回归：`node --test scripts/task-history-report.test.mjs` 全绿（含 AC-503 臂）；`node scripts/task-history-goal-gate.mjs`（不带 `--ac`）全阶段绿。

## AC

- [x] `node scripts/task-history-goal-gate.mjs --ac AC-503 --json` exit 0，`status="supported"`、`supported=true`、`reasons=[]`，`evidence.reportStates` 逐字 `["fresh","failed","stale"]`、`evidence.mechanicalSeparated=true`、`evidence.judgmentCandidateCount=2`。
- [x] 四个路径常量解析到的文件全部存在：`server/modules/quay-history/task-history-report.service.ts`、`server/modules/quay-history/task-history-report.routes.ts`、`src/modules/quay/taskHistoryReportModel.ts`、`server/modules/quay-history/tests/task-history-report.test.ts`（门的同一次运行 `evidence.focusedTests.exit=0` 即证）。
- [x] 负控：临时把任一常量指向缺失路径后，`node scripts/task-history-goal-gate.mjs --ac AC-503` exit 1 且 `status="not-evaluated"`、`reasons` 点名该缺失路径；恢复后 exit 0。贴出两次读数。
- [x] `node --test scripts/task-history-report.test.mjs` exit 0（AC-503 臂跑同一个门并断言 supported），贴出 `pass/fail` 计数。
- [x] `git show --name-only` 的落地提交只包含 `scripts/task-history-goal-gate.mjs`、`docs/evidence/THSR-004/goal-gate.json`、本任务文件；`docs/evidence/THSR-004/goal-gate.json` 内无 `/home/`、`/tmp/` 或 worktree 绝对路径。

## DoD

门在**当前树的真实路径**上运行并 exit 0：不是把 fail-closed 关掉、不是把缺失文件从检查里删掉，而是让路径表解析到 `a1b2490ee` / `a31f8cfc4` 之后的真实文件。`docs/evidence/THSR-004/goal-gate.json` 用 `--out` 重录并提交，读回 `status="supported"`；同一提交内 `node --test scripts/task-history-report.test.mjs` 全绿。负控读数（临时指向缺失路径 → not-evaluated）证明门仍会 fail-closed。不修改展示实现、不新增/删除判据、不放宽任何检查。

## Touches

- tasks/gap-ac503-gate-path-table-stale-after-quay-history-extraction.md (self)
- scripts/task-history-goal-gate.mjs
- docs/evidence/THSR-004/goal-gate.json
- scripts/task-history-report.test.mjs (covering test; AC-503 arm runs the gate)
- server/modules/quay-history/tests/task-history-report.test.ts (focused test the gate executes)

## 验证记录 (2026-12-18, worktree `task/gap-ac503-gate-path-table-stale-after-quay-history-extraction`, fork point develop `ed29dd1da`)

路径表重定向已由并发任务 `gap-task-history-gate-stale-presentation-paths`（`status: done`，提交 `3778d384d`）落到 develop；本任务按 Proposal 的退化条款执行「重跑门 + 重录证据」验证轮，不重复实现脚本改动。

- AC-503 门：`node scripts/task-history-goal-gate.mjs --ac AC-503 --json` → exit 0；`status: "supported"`、`supported: true`、`reasons: []`、`reportStates: ["fresh","failed","stale"]`、`checkpointCount: 3`、`mechanicalSeparated: true`、`judgmentCandidateCount: 2`、`evidenceTaskIds: ["task-alpha","task-beta"]`、`focusedTests.exit: 0`。
- 路径常量：四个文件 stat 全部存在；`node --test scripts/task-history-goal-gate.test.mjs` → exit 0，`tests 3 / pass 3 / fail 0`（含缺文件负臂）。
- 负控两次读数：把 `PRESENTATION_SERVICE` 临时改为 `task-history-report.service.missing.ts` → `node scripts/task-history-goal-gate.mjs --ac AC-503 --json` exit 1、`status: "not-evaluated"`、`reasons: ["missing server/modules/quay-history/task-history-report.service.missing.ts"]`；`cp` 恢复后 exit 0（`supported: true`），`git status` 仅剩证据文件改动。
- 回归：`node --test scripts/task-history-report.test.mjs` → exit 0，`tests 15 / pass 15 / fail 0`（含 `goal gate AC-503 passes against the committed presentation evidence`）。
- 证据重录：`node scripts/task-history-goal-gate.mjs --ac AC-503 --json --out docs/evidence/THSR-004/goal-gate.json` 后读回 `status: "supported"`；`grep -nE "/home/|/tmp/|claudecodeui-worktrees"` 零命中。落地提交 `3abf62890`（`git show --name-only`）只改 `docs/evidence/THSR-004/goal-gate.json`；它与此前已落地的 `scripts/task-history-goal-gate.mjs` 改动（`3778d384d`）及本任务文件共同构成 AC-503 的落地集，未修改展示实现、未新增/删除判据、未放宽 fail-closed。

## ADR-007

该轴仍暗,理由:本任务只重跑判据并重录证据，未改动 L_D/L_G 架构深轴所测量的运行时代码。