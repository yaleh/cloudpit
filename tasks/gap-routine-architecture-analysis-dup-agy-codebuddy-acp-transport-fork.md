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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-agy-codebuddy-acp-transport-fork`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/agy/acp/agy-acp-connection.ts`
- `server/modules/providers/list/codebuddy/acp/codebuddy-acp-transport.ts`
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts`
- `tasks/gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`