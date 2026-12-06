---
id: gap-routine-architecture-analysis-chat-composer-hooks-high-fanout
title: "architecture-analysis: modules/chat-composer/hooks is 17 flat hook files
  / 4,562 lines with fanOut 114 against fanIn 12 and no subdirectories, bundling
  draft, attachment, command-m"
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
modules/chat-composer/hooks is 17 flat hook files / 4,562 lines with fanOut 114 against fanIn 12 and no subdirectories, bundling draft, attachment, command-menu, slash-command, suggestion and send concerns in one directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useChatComposerState`、`useDraftState`、`useAttachmentState`、`useInputHistory`、`useSlashCommands`
- 涉及文件：
- `src/modules/chat-composer/hooks/useChatComposerState.ts:184`
- `src/modules/chat-composer/hooks/useDraftState.ts:46`
- `src/modules/chat-composer/hooks/useAttachmentState.ts:19`
- `src/modules/chat-composer/hooks/useInputHistory.ts:49`
- `src/modules/chat-composer/hooks/useSlashCommands.ts:128`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Group the hooks into draft/, attachments/, menus/ and send/ leaf packages behind index.ts barrels; AC: hooks root fileCount <= 8, each leaf <= 6 files, composer tests green, and fanOut recorded as residual rather than claimed reduced.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `chat-composer-hooks-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-composer/hooks/useChatComposerState.ts`
- `src/modules/chat-composer/hooks/useDraftState.ts`
- `src/modules/chat-composer/hooks/useAttachmentState.ts`
- `src/modules/chat-composer/hooks/useInputHistory.ts`
- `src/modules/chat-composer/hooks/useSlashCommands.ts`
- `tasks/gap-routine-architecture-analysis-chat-composer-hooks-high-fanout.md`