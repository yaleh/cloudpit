---
id: gap-routine-architecture-analysis-god-package-server-voice-realtime-connection
title: "architecture-analysis: server scope bcc56acf (fresh):
  modules/voice-realtime/connection is 16 direct files / 43 entities / 9,747 LOC
  (fieldCount 270), entity-relation fanIn 5 / fan"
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
server scope bcc56acf (fresh): modules/voice-realtime/connection is 16 direct files / 43 entities / 9,747 LOC (fieldCount 270), entity-relation fanIn 5 / fanOut 175; connection lifecycle, frame routing, narrator queue, trunk-step handlers and settings composition are one flat package, and all 15 files already form one file-level SCC (open needs-human task file-scc-server-voice-realtime-connection-15).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796817371148` · ts `2026-12-09T11:56:11.148Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`VoiceRealtimeConnection`、`handleVoiceRealtimeConnection`、`installConnectionTransport`、`buildVoiceRealtimeNarratorWiring`、`createDefaultVoiceRealtimeTrunkSteps`、`composeVoiceRealtimeInstructions`
- 涉及文件：
- `server/modules/voice-realtime/connection/voice-realtime-ws-proxy.service.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-connection-turn.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-narrator.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-trunk-step-handlers.ts:1`
- `server/modules/voice-realtime/connection/voice-realtime-settings.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
extract narrator + narrator-queue into connection/narration/ and trunk-steps + trunk-step-handlers into connection/trunk/ (leaf contracts first, per the open file-SCC task); AC: each leaf <=19 files / <=49 entities, the file-level SCC count for the package drops from 1 to 0, voice-realtime connection tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-09T11:56:11.148Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-server-voice-realtime-connection`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/voice-realtime/connection/voice-realtime-ws-proxy.service.ts`
- `server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts`
- `server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts`
- `server/modules/voice-realtime/connection/voice-realtime-connection-turn.ts`
- `server/modules/voice-realtime/connection/voice-realtime-narrator.ts`
- `server/modules/voice-realtime/connection/voice-realtime-trunk-step-handlers.ts`
- `server/modules/voice-realtime/connection/voice-realtime-settings.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-voice-realtime-connection.md`