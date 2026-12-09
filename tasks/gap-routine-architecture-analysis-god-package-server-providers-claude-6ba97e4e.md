---
id: gap-routine-architecture-analysis-god-package-server-providers-claude-6ba97e4e
title: "architecture-analysis: server scope bcc56acf (fresh):
  modules/providers/list/claude is 19 direct files / 49 entities / 76 methods /
  9,678 LOC; entity-relation fanOut 362 (highest i"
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
server scope bcc56acf (fresh): modules/providers/list/claude is 19 direct files / 49 entities / 76 methods / 9,678 LOC; entity-relation fanOut 362 (highest in server) and module-graph fanOut 14 — provider adapter, SDK resident runtime, resident-outcome handlers and token-usage summarizers share one flat package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796817371148` · ts `2026-12-09T11:56:11.148Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`ClaudeRuntimeState`、`createSdkResidentProcess`、`ClaudeResidentHostDriver`、`ClaudeProvider`、`ClaudeSessionsProvider`、`createDefaultClaudeResidentLifecycleOutcomeRegistry`、`summarizeClaudeTokenUsage`
- 涉及文件：
- `server/modules/providers/list/claude/claude-runtime.provider.ts:1`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:1`
- `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts:1`
- `server/modules/providers/list/claude/claude-session-synchronizer.provider.ts:1`
- `server/modules/providers/list/claude/claude-token-usage.provider.ts:1`
- `server/modules/providers/list/claude/claude.provider.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
extract the resident runtime trio (claude-runtime / claude-host-driver / claude-resident-outcome*) into claude/resident/ and token-usage + transcript-format into claude/telemetry/; keep claude.provider.ts + the provider-interface files at the root; AC: each leaf <=19 files / <=49 entities, the provider registry still resolves every Claude capability, claude provider tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-09T11:56:11.148Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-providers-claude`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts`
- `server/modules/providers/list/claude/claude-session-synchronizer.provider.ts`
- `server/modules/providers/list/claude/claude-token-usage.provider.ts`
- `server/modules/providers/list/claude/claude.provider.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-providers-claude-6ba97e4e.md`