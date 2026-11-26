---
id: gap-routine-architecture-analysis-dup-save-status-auto-clear-effect
title: "architecture-analysis: archguard group 42ea3ae4 (52 tokens / 8 lines, 3
  members): the same 'if status null return; setTimeout(clear, N); clearTimeout
  cleanup' effect is written in "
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
archguard group 42ea3ae4 (52 tokens / 8 lines, 3 members): the same 'if status null return; setTimeout(clear, N); clearTimeout cleanup' effect is written in three hooks, differing only in the timeout literal

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795693758156` · ts `2026-11-26T11:49:18.156Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useMcpServers`、`useSettingsController`、`useProviderSkills`
- 涉及文件：
- `src/modules/mcp/hooks/useMcpServers.ts:490`
- `src/modules/settings/hooks/useSettingsController.ts:325`
- `src/modules/skills/hooks/useProviderSkills.ts:320`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Extract useAutoClear(setter, ms) into src/shared/hooks and use it at all three sites; AC: one implementation, the 2000/2000/6000 ms timings preserved and their tests green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-26T11:49:18.156Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-save-status-auto-clear-effect`（routine `architecture-analysis`，runId `architecture-analysis-1795693758156`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/mcp/hooks/useMcpServers.ts`
- `src/modules/settings/hooks/useSettingsController.ts`
- `src/modules/skills/hooks/useProviderSkills.ts`
- `tasks/gap-routine-architecture-analysis-dup-save-status-auto-clear-effect.md`