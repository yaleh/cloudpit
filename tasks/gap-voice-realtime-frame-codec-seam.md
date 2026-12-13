---
id: gap-voice-realtime-frame-codec-seam
title: P1 voice-realtime 帧编解码接缝：2456 LOC / fan-out 139 的 frames 抽出纯
  codec，连接对象不再拥有 wire 细节
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh server file/class graph shows the voice realtime connection is a coupling hotspot:

- `voice-realtime-connection-frames.ts`: **2456 LOC**, fan-out **139**
- `voice-realtime-connection.ts`: `VoiceRealtimeConnection` fan-in **147**
- `voice-realtime-connection-transport.ts`: 998 LOC, fan-out 60
- `voice-realtime-connection-turn.ts`: 1059 LOC, fan-out 44

Frame codec/serialization, transport state, and turn/session orchestration are mixed in one connection cluster. This task extracts the frame codec behind a pure typed module/port so connection lifecycle does not own wire-format details.

**Non-goals**: no protocol/wire-format change; no new realtime feature; no proxy/bridge redesign beyond the codec seam; no threshold change.

## Plan

1. Freeze baseline: `voice-realtime-connection-frames.ts` 2456 LOC / fan-out 139; `VoiceRealtimeConnection` fan-in 147.
2. Identify pure frame encode/decode/normalize functions and their tests; extract into a codec module with explicit input/output types.
3. Keep connection/transport/turn modules importing the codec; no duplicate frame parsing.
4. Add codec contract tests (round-trip, malformed frames, unknown event, ordering) and keep existing resilience tests green.
5. Re-run archguard: frames file LOC/fan-out decrease; `VoiceRealtimeConnection` fan-in does not increase; cycles remain empty.
6. Record typecheck/anti-drift.

## AC

- [ ] AC1 **帧编解码接缝**：纯 frame codec 抽成独立模块/端口，导出显式类型（如 `VoiceFrame` / `EncodedVoiceFrame` / `VoiceFrameCodec`）；连接、transport、turn 通过该接缝调用；贴文件与调用点。
- [ ] AC2 **耦合读数下降**：`voice-realtime-connection-frames.ts` 的 LOC 从 **2456** 下降、fan-out 从 **139** 下降；贴 before/after；`VoiceRealtimeConnection` fan-in 不得高于 **147**。
- [ ] AC3 **协议/行为不变**：现有 voice-realtime resilience、transport、turn、interrupt、queue 相关测试全绿；贴命令与 tests/pass/fail；无 wire 格式、错误码、事件顺序变化。
- [ ] AC4 **codec contract 全绿**：新增/更新的 round-trip、malformed frame、unknown event、ordering 测试 exit 0；贴 tests/pass/fail。
- [ ] AC5 **无新增环**：server scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与基线对比不能新增环。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-voice-realtime-frame-codec-seam --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。

## DoD

真实抽出 voice frame codec 并验证：

(a) codec 模块、导出类型与调用点；
(b) frames LOC / fan-out / `VoiceRealtimeConnection` fan-in before/after；
(c) 现有 voice-realtime 测试与 codec contract 的 tests/pass/fail；
(d) 无 wire 变化的行为证据；
(e) cycle 检测 `cycles=[]` / `maxScc=1`；
(f) anti-drift 与阈值未改；
(g) 若无法降低耦合，记录剩余职责与 follow-up，不得只搬文件。

## Touches

- server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts
- server/modules/voice-realtime/connection/voice-realtime-frame-codec.ts (new)
- server/modules/voice-realtime/connection/voice-realtime-connection.ts
- server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts
- server/modules/voice-realtime/connection/voice-realtime-connection-turn.ts
- server/modules/voice-realtime/connection/voice-realtime-contract.ts
- server/modules/voice-realtime/tests/voice-realtime-frame-codec.test.ts (new)
- server/modules/voice-realtime/tests/voice-realtime-connection-resilience.test.ts
- server/modules/voice-realtime/tests/voice-realtime-dashscope-transport.test.ts
- tasks/gap-voice-realtime-frame-codec-seam.md