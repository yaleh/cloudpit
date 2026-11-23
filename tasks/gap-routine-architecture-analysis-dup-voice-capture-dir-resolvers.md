---
id: gap-routine-architecture-analysis-dup-voice-capture-dir-resolvers
title: "architecture-analysis: 102-token clone: both resolvers implement the
  identical rule (explicit trimmed arg wins, else
  path.dirname(defaultAuthDatabasePath() ?? databasePath) joined "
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
102-token clone: both resolvers implement the identical rule (explicit trimmed arg wins, else path.dirname(defaultAuthDatabasePath() ?? databasePath) joined with CAPTURE_DIRECTORY_NAME) across the two voice modules; only the exported name and CAPTURE_DIRECTORY_NAME constant binding differ.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795434489547` · ts `2026-11-23T11:48:09.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`resolveVoiceCaptureDir`、`resolveVoiceRealtimeCaptureDir`
- 涉及文件：
- `server/modules/voice-realtime/transport/voice-realtime-audio-capture.ts:188`
- `server/modules/voice/voice-capture.ts:562`
- kind：`duplicate-code`
- verdict：`confirmed`

## Requested action
Implement it once (e.g. in the existing voice capture-dir helper) and have both modules re-export/import it instead of carrying a copy.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-23T11:48:09.547Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `dup-voice-capture-dir-resolvers`（routine `architecture-analysis`，runId `architecture-analysis-1795434489547`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/voice-realtime/transport/voice-realtime-audio-capture.ts`
- `server/modules/voice/voice-capture.ts`
- `tasks/gap-routine-architecture-analysis-dup-voice-capture-dir-resolvers.md`