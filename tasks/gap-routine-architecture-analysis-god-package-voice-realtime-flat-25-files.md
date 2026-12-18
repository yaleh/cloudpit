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

## 处置（已修）
结论：**修掉**，不是「已注意到」。

1. 分组：`src/modules/chat-voice/voice-realtime/` 的 25 个平铺文件移入
   `controllers/`（10 个 `*Controller`）、`audio/`（audioSource 及其拆分、audioFrameEncoding、narratorWav、soundCue）、
   `captions/`（captionOrdering、placeCaptions 及其拆分）、`components/`（Bar、Waveform、Copy、Types、PendingMessageCard、useFollowSentRun、useVoiceRealtimeSession），
   共享契约（protocol / wire / caption / session types）下沉到最低层零出边叶子 `contracts/`。
   子包依赖是 DAG：`root → {components,controllers,captions,audio,contracts}`、`components → controllers`、
   `controllers → {captions,contracts,audio}`、`captions → contracts`、`contracts → audio`；没有任何子包回指 root，
   因此目录级 SCC 保持 0。root 目录现在只剩 `index.ts` 这一个 barrel（原 25 个平铺文件）。
2. 拆分四个超 260 行文件：
   - `audioSource.ts` 519 → `audioContract` + `microphoneAcquisition` + `microphoneSource` + `fileSource` + `pacedFileSource`，barrel 只做 re-export；
   - `placeCaptions.ts` 674 → `captionText` + `captionStateRows` + `captionDeliveryRows` + `captionPlacement`，barrel 只做 re-export；
   - `VoiceRealtimeBar.tsx` 480 → `VoiceRealtimeBar`(250) + `VoiceRealtimeBarWaveform` + `voiceBarCopy` + `voiceBarTypes`；
   - `voiceRealtimeController.ts` 724 → 624：服务端帧分派抽到 `controllers/voiceRealtimeFrameRouter.ts`（唯一真实 export seam）；
     余下 624 行是一个连续的 hook 状态机，其「cohesive halves」本来就是已拆出的 10 个 sibling controller，
     再拆需重写 hook 接口，故保留并按移动文件 re-key 到 lineBudget 基线（仍未过 260，棘轮按路径重键，见 ADR-007）。
3. 公开 import 面不变：`src/modules/chat-voice/index.ts` 导出的名字集合未改；包入口说明符
   `@/modules/chat-voice/voice-realtime`（root `index.ts`）未改。仅更新了包内与仓内引用的深路径。
4. 路径键控棘轮同批重键（不抬阈值）：`architecture-ratchet.baseline.json` 的 `lineBudget.grandfathered`
   把 `voiceRealtimeController` 从旧路径重键到 `controllers/voiceRealtimeController.ts`=624（其余三个已 <260，删除旧键），
   `moduleMutableState` 把 `audioSource`→`audio/microphoneAcquisition`=3、`soundCue`→`audio/soundCue`=1，
   `hookStateHeavy` 重键到 `controllers/voiceRealtimeController.ts`=62；`lineBudget.totalLines` 按 merge develop 后的实测下调到 311531。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-voice-realtime-flat-25-files`（routine `architecture-analysis`，runId `architecture-analysis-1797562928651`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录（在本 worktree 实跑，merge develop 后重测）
- `npx tsc --noEmit -p tsconfig.json` → exit 0
- `npx tsc --noEmit -p server/tsconfig.json` → exit 0
- `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0
- `npx vitest run src/modules/chat-voice src/modules/chat/tests` → 167 files / 1399 tests passed
- `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts server/shared/tests/frontend-import-cycle-budget.test.ts` → merge develop 后 28 tests passed；目录 SCC=0，fileSccs 仍只有 architecture 的 2 文件环；lineBudget total=311531=pinned
- `npx tsx --test ... server/modules/voice-realtime/tests/voice-realtime-segmented-default.test.ts` → passed（merge 前同批 38 tests）
- `node --test scripts/asr-single-implementation-check.test.mjs` → 8 tests passed
- `npx oxlint src/modules/chat-voice/voice-realtime` → exit 0
- 包根直铺文件：25 → 1（`index.ts`）

## ADR-007
- L_G frontend-import-cycle-budget: directoryCycles=0 fileSccs=2
- L_D architecture-lineBudget: total=311531 pinned=311531

## Touches
- `src/modules/chat-voice/voice-realtime/index.ts`
- `src/modules/chat-voice/voice-realtime/audioSource.ts`
- `src/modules/chat-voice/voice-realtime/placeCaptions.ts`
- `src/modules/chat-voice/voice-realtime/VoiceRealtimeBar.tsx`
- `src/modules/chat-voice/voice-realtime/audio/audioContract.ts`
- `src/modules/chat-voice/voice-realtime/audio/audioFrameEncoding.ts`
- `src/modules/chat-voice/voice-realtime/audio/audioSource.ts`
- `src/modules/chat-voice/voice-realtime/audio/fileSource.ts`
- `src/modules/chat-voice/voice-realtime/audio/microphoneAcquisition.ts`
- `src/modules/chat-voice/voice-realtime/audio/microphoneSource.ts`
- `src/modules/chat-voice/voice-realtime/audio/narratorWav.ts`
- `src/modules/chat-voice/voice-realtime/audio/pacedFileSource.ts`
- `src/modules/chat-voice/voice-realtime/audio/soundCue.ts`
- `src/modules/chat-voice/voice-realtime/captions/captionDeliveryRows.ts`
- `src/modules/chat-voice/voice-realtime/captions/captionOrdering.ts`
- `src/modules/chat-voice/voice-realtime/captions/captionPlacement.ts`
- `src/modules/chat-voice/voice-realtime/captions/captionStateRows.ts`
- `src/modules/chat-voice/voice-realtime/captions/captionText.ts`
- `src/modules/chat-voice/voice-realtime/captions/placeCaptions.ts`
- `src/modules/chat-voice/voice-realtime/components/useFollowSentRun.ts`
- `src/modules/chat-voice/voice-realtime/components/useVoiceRealtimeSession.ts`
- `src/modules/chat-voice/voice-realtime/components/voiceBarCopy.ts`
- `src/modules/chat-voice/voice-realtime/components/voiceBarTypes.ts`
- `src/modules/chat-voice/voice-realtime/components/VoicePendingMessageCard.tsx`
- `src/modules/chat-voice/voice-realtime/components/VoiceRealtimeBar.tsx`
- `src/modules/chat-voice/voice-realtime/components/VoiceRealtimeBarWaveform.tsx`
- `src/modules/chat-voice/voice-realtime/contracts/voiceRealtimeCaptionTypes.ts`
- `src/modules/chat-voice/voice-realtime/contracts/voiceRealtimeProtocol.ts`
- `src/modules/chat-voice/voice-realtime/contracts/voiceRealtimeSessionTypes.ts`
- `src/modules/chat-voice/voice-realtime/contracts/voiceRealtimeWireTypes.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeCaptionController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeCaptureController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeConnectionController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeDeliveryController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeFrameRouter.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeLifecycleController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeNarratorStreamController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeSegmentController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeSignalController.ts`
- `src/modules/chat-voice/voice-realtime/controllers/voiceRealtimeTtsController.ts`
- `src/modules/chat-voice/voice-realtime/tests/voiceRealtimeController.test.ts`
- `src/modules/chat-voice/index.ts`
- `src/modules/chat/voice-realtime/tests/soundCue.test.ts`
- `src/modules/chat/voice-realtime/tests/useVoiceRealtimeSession.segmented.test.tsx`
- `src/modules/chat/voice-realtime/tests/useVoiceRealtimeSession.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceAttributionRewriteGap.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceCaptionShownState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceCaptureReadyState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceDeliveryState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voicePendingMessageCard.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceRealtimeNarratorStream.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceSegmentHonestState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceSegmentLostState.test.tsx`
- `src/modules/chat/voice-realtime/tests/voiceStopVsExit.test.tsx`
- `e2e/session-lifecycle-scenario.spec.ts`
- `server/modules/voice-realtime/tests/voice-realtime-segmented-default.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-voice-realtime-flat-25-files.md`