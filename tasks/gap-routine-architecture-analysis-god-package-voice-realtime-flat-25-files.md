---
id: gap-routine-architecture-analysis-god-package-voice-realtime-flat-25-files
title: "architecture-analysis: 25 flat files / 51 entities / fanOut 108
  (tooManyFiles + tooManyEntities); four files exceed 260 lines (724, 674, 519,
  480) and the package's local import gr"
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
25 flat files / 51 entities / fanOut 108 (tooManyFiles + tooManyEntities); four files exceed 260 lines (724, 674, 519, 480) and the package's local import graph has 0 SCCs, so grouping is structurally safe.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797562928651` · ts `2026-12-18T03:02:08.651Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-voice-realtime-flat-25-files`
- 观测符号：`createVoiceRealtimeController`、`microphoneAudioSource`、`placeCaptionsChronologically`、`VoiceRealtimeBar`
- 涉及文件：
- `src/modules/chat-voice/voice-realtime/voiceRealtimeController.ts:720`
- `src/modules/chat-voice/voice-realtime/audioSource.ts:261`
- `src/modules/chat-voice/voice-realtime/placeCaptions.ts:478`
- `src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx:249`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Group the flat directory into controllers/, audio/, captions/ and components/ and split the four oversized files along their existing export seams; verify the directory-level cycle count stays 0 and that no public import path in src/modules/chat-voice changes.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-voice-realtime-flat-25-files` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-18T03:02:08.651Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-voice-realtime-flat-25-files`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/chat-voice/voice-realtime/voiceRealtimeController.ts`
- `src/modules/chat-voice/voice-realtime/audioSource.ts`
- `src/modules/chat-voice/voice-realtime/placeCaptions.ts`
- `src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx`
- `tasks/gap-routine-architecture-analysis-god-package-voice-realtime-flat-25-files.md`