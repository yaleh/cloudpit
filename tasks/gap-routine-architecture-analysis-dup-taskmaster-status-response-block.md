---
id: gap-routine-architecture-analysis-dup-taskmaster-status-response-block
title: "architecture-analysis: Two 22-line child-process callbacks (archgroup
  6fdfe82d, 131 tokens) that broadcast via WebSocket then emit the identical
  res.json success body / res.status("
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
Two 22-line child-process callbacks (archgroup 6fdfe82d, 131 tokens) that broadcast via WebSocket then emit the identical res.json success body / res.status(500) error body, differing only in 'Set task status' vs 'Update task' strings.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795607312212` · ts `2026-11-25T11:48:32.212Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`setTaskStatusHandler`、`updateTaskStatusHandler`
- 涉及文件：
- `server/modules/taskmaster/taskmaster.routes.ts:747`
- `server/modules/taskmaster/taskmaster.routes.ts:784`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract respondTaskmasterResult(res,{projectId,projectPath,taskId,label},result) and call it from both routes.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-25T11:48:32.212Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-taskmaster-status-response-block`（routine `architecture-analysis`，runId `architecture-analysis-1795607312212`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 处置记录
- 处置：修复（提取共享 responder）。`server/modules/taskmaster/taskmaster.routes.ts` 新增 `respondTaskmasterResult(res, {projectId, projectPath, taskId, label}, result)`，成功响应体 / 500 错误体 / WebSocket 广播的构造只剩一处；`PUT /update-task/:projectId/:taskId` 的 set-status 与 update-task 两条子进程回调各自只传 label 文案（`Set task status` / `Update task`），原先两条 22 行、仅字符串不同的回调不再重复。
- 机械复核：`grep -n respondTaskmasterResult server/modules/taskmaster/taskmaster.routes.ts` → 定义 1 处（:73）+ 调用 2 处（:778、:803）。`label.successMessage` / `label.error` 各出现 1 次，响应体形状不再有第二份。
- 实跑证据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/taskmaster/tests/taskmaster.routes.test.ts` → tests 5 / pass 5 / fail 0；新增用例 `TaskMaster mutation routes share one success/failure response shaper` 逐臂覆盖两条路由的 success + 500 error（各自的 message / error 文案保持不变），并断言成功臂各广播一帧、失败臂不广播。
- `npx oxlint server/modules/taskmaster/taskmaster.routes.ts server/modules/taskmaster/tests/taskmaster.routes.test.ts` → exit 0。
- 2026-11-30 复验（第二轮 worker，worktree 已 merge develop `1dd54add8`）：`wc -l server/modules/taskmaster/taskmaster.routes.ts` → 1472，等于 `server/shared/tests/architecture-ratchet.baseline.json` 的 1472（上一轮 suite 报的 1479 已由 `ba7d1bfa6` 修平，读数未上调）。
- 复验读数：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → tests 6 / pass 6 / fail 0；`npx tsc --noEmit -p tsconfig.json`、`-p server/tsconfig.json`、`-p scripts/tsconfig.json` 三条 typecheck 均 exit 0（上一轮的 sensevoice TS2307 随 develop 合入 `891673312` 消失）；`--test server/modules/taskmaster/tests/taskmaster.routes.test.ts` → tests 5 / pass 5 / fail 0；`anti-drift-touches-check --merge-target develop` → `ANTI-DRIFT OK`（2 actual file(s) 全在 Touches 内）。

该轴仍暗,理由:本次为重复响应代码提取，无分歧轴可测

## Touches
- `server/modules/taskmaster/taskmaster.routes.ts`
- `server/modules/taskmaster/tests/taskmaster.routes.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-taskmaster-status-response-block.md`

## Blocker

**2026-11-29T12:12:02.412Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles server/modules/taskmaster/taskmaster.routes.ts 1472→1479 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,server/shared/tests/architecture-ratchet.test.ts,typecheck,server/shared/tests/architecture-ratchet.test.ts changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：876048f2-43bf-4fa7-8c74-3df9aa63c0ae
- 2026-11-30 复验结论：oversize 1479 已在 `ba7d1bfa6` 修平到 1472（=基线）；typecheck 的两条 sensevoice TS2307 随 develop 合入 `891673312`（本地 `falcon-sensevoice.d.ts` + 调用期动态 import）消失；本轮单跑 ratchet / typecheck / 本任务测试 / anti-drift 均为绿。
