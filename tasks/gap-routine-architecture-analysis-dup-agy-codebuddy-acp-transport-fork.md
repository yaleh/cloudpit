---
id: gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork
title: "architecture-analysis: archguard duplicate reading of scope server
  (bcc56acf) reports 14 clone groups; 10 of them are the agy→codebuddy provider
  fork — requireUsable (18 stmts/117 "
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
archguard duplicate reading of scope server (bcc56acf) reports 14 clone groups; 10 of them are the agy→codebuddy provider fork — requireUsable (18 stmts/117 tok), attach (13/107), close (13/88), writeFrame (13/98), readToolContent (13/184), readAgyAcpAvailableCommands vs readCodebuddyAvailableCommands (15/145), available-commands union (8/111), host-driver run (8/132) and two anonymous handlers (9/89, 6/55) — 156 savable lines with only the provider-name string differing.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796944839929` · ts `2026-12-10T23:20:39.929Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`requireUsable`、`attach`、`close`、`writeFrame`、`readToolContent`、`readAgyAcpAvailableCommands`、`run`
- 涉及文件：
- `server/modules/providers/list/agy/acp/agy-acp-connection.ts:616`
- `server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts:463`
- `server/modules/providers/list/agy/acp/agy-acp-connection.ts:745`
- `server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts:592`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:322`
- `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:217`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract a shared ACP transport/connection base (server/modules/providers/shared/acp/ or shared/ports) parameterised by provider name and error code, and make both agy-acp-connection.ts and codebuddy-acp-transport.ts thin subclasses; same for the two host-driver run loops. Scope the extract to the three learners (agy, codebuddy, dsh) before the fork grows further.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-10T23:20:39.929Z

## 复核与处置
结论：**修掉**。逐组复核 finding 的 10 个 clone group，全部落到一处共享实现；agy / codebuddy 两learner 变成薄壳，provider 特有行为（agy 的 progress watchdog + late-reply、codebuddy 的 fixed/idle deadline）保留在子类 seam 上。

- `requireUsable` / `attach` / `close` / `writeFrame` 与两个匿名断开处理器 → `server/modules/providers/shared/base/acp-connection.ts` 的 `AcpConnectionBase`；`AgyAcpConnection` / `CodebuddyAcpConnection` 只实现 `request()` + `observeInboundFrame()` / `settleReply()` / `abandonPending()` 三个 seam。error code 前缀（AGY/CODEBUDDY）与 provider 名参数化，错误语句逐字不变。
- 进程组 spawn/readline/exit transport → `server/modules/providers/shared/base/acp-transport.ts`；`agy-acp-process.ts` 与 `startCodebuddyAcpProcess` 现在是一行默认命令包装（`agy acp` / `codebuddy --acp`）。
- `readToolContent`（及 `readContentText`）→ `shared/base/acp-update.ts` 的 `readAcpToolContent` / `readAcpContentText`；两边 normalize 只保留各自 `rawOutput` 键的差异（`output` vs `text`）。
- `readAgyAcpAvailableCommands` vs `readCodebuddyAvailableCommands` → 共享 `readAcpAvailableCommands`，provider 导出改为一行委托（导出名与签名不变）。
- available-commands union → 共享 `mergeAcpAvailableCommands`，`readAgyAvailableCommandsUnion` / `readCodebuddyAvailableCommandsUnion` 委托。
- host-driver `run`（8/132）→ 共享 `runResidentTurn`（`shared/base/resident-turn-run.ts`），provider 只传 label 与 `*_HOST_NOT_STARTED` code + 自身私有动词。

## 验证记录
- `npx tsc --noEmit -p server/tsconfig.json`：干净（无输出；merge develop 后复跑仍干净）。
- provider 测试全量：`npx tsx --tsconfig server/tsconfig.json --test --test-concurrency=8 server/modules/providers/tests/*.test.ts` → tests 1131, pass 1125, fail 0, skipped 6。
- ACP transport 定向集（agy ceiling/watchdog/cancel、codebuddy ceiling/resident/reject/model-catalog/commands、agy resident/acp）→ 61 pass / 0 fail。
- `server/shared/tests/architecture-ratchet.test.ts` + `server/shared/tests/server-import-cycle-budget.test.ts` → 20 pass / 0 fail（merge develop 后复跑；新文件均 <800 行、无 module-level 可变状态、shared/base 已在既有 manifest 内）。
- 净删除 779 行（9 个既有文件 202 insertions / 981 deletions，另有 4 个共享新文件）。

## ADR-007
- L_G server-import-cycle-budget: cycles=0, unresolvedInternal=17, staticFileEdges=3228, dynamicFileEdges=4

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-agy-codebuddy-acp-transport-fork`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/acp/agy-acp-connection.ts`
- `server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts`
- `server/modules/providers/list/agy/acp/agy-acp-process.ts`
- `server/modules/providers/list/agy/acp/agy-acp-normalize.ts`
- `server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts`
- `server/modules/providers/list/agy/host/agy-resident-state.ts`
- `server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts`
- `server/modules/providers/shared/base/acp-transport.ts`
- `server/modules/providers/shared/base/acp-connection.ts`
- `server/modules/providers/shared/base/acp-update.ts`
- `server/modules/providers/shared/base/resident-turn-run.ts`
- `tasks/gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`
