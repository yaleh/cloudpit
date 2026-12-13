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

- [x] AC1 **帧编解码接缝**：纯 frame codec 抽成独立模块/端口，导出显式类型（如 `VoiceFrame` / `EncodedVoiceFrame` / `VoiceFrameCodec`）；连接、transport、turn 通过该接缝调用；贴文件与调用点。
  - 文件：`server/modules/voice-realtime/connection/contracts/voice-realtime-frame-codec.ts`（新增，纯函数、无运行时依赖；loc=222、archguard outDegree=0）。导出 `VoiceFrame`、`EncodedVoiceFrame`、`VoiceFrameCodec`、`encodeVoiceRealtimeFrame`、`describeVoiceRealtimeFrame`、`decodeVoiceRealtimeFrame`、`createVoiceRealtimeFrameCodec`。
  - 调用点：`voice-realtime-connection-frames.ts` 的 `this.send`（`describeVoiceRealtimeFrame` + `encodeVoiceRealtimeFrame`，是唯一的 wire 序列化）；`connection/trunk/voice-realtime-trunk-step-handlers.ts` 的 `before-frame` 步骤（`decodeVoiceRealtimeFrame`，旧名 `readVoiceRealtimeInboundFrame` 为别名，无第二份解析）；`connection-transport.ts` / `connection-turn.ts` 的所有 outbound 帧都经该 `send` 接缝发出（transport: `this.send(errorFrame(...))`；turn 的 `queue_reconcile` / `run_output_request` / `pending` / `segment_ack` 等 `this.send(...)`）。
  - 层级：codec 放在 `connection/contracts/` 叶子而非 connection 根，因为 `trunk/` 只允许单向 import `contracts/`；放根会闭合 `connection ↔ connection/trunk` 目录 SCC。

- [x] AC2 **耦合读数下降**：`voice-realtime-connection-frames.ts` 的 LOC 从 **2456** 下降、fan-out 从 **139** 下降；贴 before/after；`VoiceRealtimeConnection` fan-in 不得高于 **147**。
  - 测量命令：`node /data/home/yale/work/archguard/dist/cli/index.js analyze --sources <worktree>/server --lang typescript --format json --work-dir <tmp> --no-cache`，读 `output/server/class/all-classes.json` 的 `metrics.fileStats` / `metricVector`。
  - before：frames `loc=2456 outDegree=139`；connection `inDegree=146`。
  - after：frames `loc=2262 outDegree=135`；connection `inDegree=146`（≤147，未上升）。
  - 新 codec：`loc=222 outDegree=0 inDegree=4`（纯叶子）。`frame-handlers.ts`（承接 inbound routing）`loc=615 outDegree=9`。全仓 `maxOutDegree` 139→135。

- [x] AC3 **协议/行为不变**：现有 voice-realtime resilience、transport、turn、interrupt、queue 相关测试全绿；贴命令与 tests/pass/fail；无 wire 格式、错误码、事件顺序变化。
  - 本树绿（`tsx --tsconfig server/tsconfig.json --test <files>`）：resilience + dashscope-transport + segmented-default + segmented-protocol = 60 pass / 0 fail；continuous-empty-guard-span + caption-item-attribution + ws-proxy.protocol-simulation = 44 pass / 0 fail；trunk-steps + context-injection + frame-registry + interrupt-fence + codec = 26 pass / 0 fail；bounded-queue 6 pass、queue-reconcile-poll 2 pass、queue-depth-* 全绿、turn-detection/closing-turn 全绿。
  - 预存 develop 红（与本改动无关，已在干净 worktree 于 fork commit `1217d19b9` 逐一复现，同样读数）：`voice-realtime-uplink-vad-seam.test.ts` VERIFY AC2 `87 !== 52`（34 tests / 33 pass / 1 fail，纯 develop 树同红）；`voice-realtime-interrupt.test.ts` real-assembly 4 条（14/10/4，纯 develop 树同红）；`voice-realtime-queue-lifecycle-completion.test.ts` 2 条（7/5/2，纯 develop 树同红）。本改动未新增任何红。
  - wire 不变：codec 的 encode 仍是 `JSON.stringify(frame)`；decode 为原 `readVoiceRealtimeInboundFrame` 逐行搬迁（无字段/默认值/丢弃规则改动）；`send` 的 journal 行由原内联模板逐字搬迁到 `describeVoiceRealtimeFrame`。codec 契约测试覆盖 round-trip / malformed / unknown / ordering。

- [x] AC4 **codec contract 全绿**：新增/更新的 round-trip、malformed frame、unknown event、ordering 测试 exit 0；贴 tests/pass/fail。
  - `tsx --tsconfig server/tsconfig.json --test server/modules/voice-realtime/tests/voice-realtime-frame-codec.test.ts` → tests 11 / pass 11 / fail 0，exit 0。涵盖：outbound/inbound round-trip、13 种 malformed 输入、已知类型缺字段、unknown type（大小写敏感）、流式 ordering、journal 行、`VoiceFrameCodec` port，以及「trunk 别名 === codec decode（无第二份 reader）」。

- [x] AC5 **无新增环**：server scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与基线对比不能新增环。
  - `tsx --test server/shared/tests/server-import-cycle-budget.test.ts` → 16/16 pass。目录读数 `sccs=[]`（maxScc=1）；文件级 `nonTrivialSccs` 仍只有 baseline 内的两个组（size 6 / size 3），无新成员、无新组；`unresolvedInternal=17`（预算 19）、`nonLiteralDynamic=2` 不变。

- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-voice-realtime-frame-codec-seam --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
  - 改动文件：`connection/voice-realtime-connection-frames.ts`、`connection/voice-realtime-frame-handlers.ts`、`connection/trunk/voice-realtime-trunk-step-handlers.ts`、`connection/contracts/voice-realtime-frame-codec.ts`（新）、`tests/voice-realtime-frame-codec.test.ts`（新）、`tasks/gap-voice-realtime-frame-codec-seam.md`；均已声明于 Touches。未改任何 ratchet / baseline / threshold 文件。
  - anti-drift 实测见下方 Verification readings。

## DoD

真实抽出 voice frame codec 并验证：

(a) codec 模块、导出类型与调用点 — `connection/contracts/voice-realtime-frame-codec.ts` 导出 `VoiceFrame`/`EncodedVoiceFrame`/`VoiceFrameCodec`；`send`、trunk `before-frame`、turn/transport 的 `this.send` 为调用点。
(b) frames LOC / fan-out / `VoiceRealtimeConnection` fan-in before/after — 2456→2262 / 139→135 / 146→146。
(c) 现有 voice-realtime 测试与 codec contract 的 tests/pass/fail — 见 AC3/AC4；除 fork commit 已复现的 develop 预存红外均绿。
(d) 无 wire 变化的行为证据 — 原 encode/decode/describe 逐行搬迁；codec 契约测试与既有协议模拟/分段/一致性测试全绿。
(e) cycle 检测 `cycles=[]` / `maxScc=1` — 目录 sccs=[]，文件 SCC 与 baseline 一致。
(f) anti-drift 与阈值未改 — 见 AC6。
(g) 若无法降低耦合，记录剩余职责与 follow-up — 已实际降低（frames loc −194、outDegree −4）；剩余职责：inbound routing 的 socket wiring 仍在 connection 簇内（已从 frames chunk 移到 frame-handlers），transport/turn 的帧组装仍与业务状态交织，后续可继续拆 turn 的 frame-building。

## Touches

- server/modules/voice-realtime/connection/voice-realtime-connection-frames.ts
- server/modules/voice-realtime/connection/contracts/voice-realtime-frame-codec.ts (new)
- server/modules/voice-realtime/connection/voice-realtime-frame-handlers.ts
- server/modules/voice-realtime/connection/trunk/voice-realtime-trunk-step-handlers.ts
- server/modules/voice-realtime/connection/voice-realtime-connection.ts
- server/modules/voice-realtime/connection/voice-realtime-connection-transport.ts
- server/modules/voice-realtime/connection/voice-realtime-connection-turn.ts
- server/modules/voice-realtime/connection/voice-realtime-contract.ts
- server/modules/voice-realtime/tests/voice-realtime-frame-codec.test.ts (new)
- server/modules/voice-realtime/tests/voice-realtime-connection-resilience.test.ts
- server/modules/voice-realtime/tests/voice-realtime-dashscope-transport.test.ts
- tasks/gap-voice-realtime-frame-codec-seam.md

## Verification readings

- L_G archguard: cycles=0 maxScc=1
- L_D archguard: frames_loc_before=2456 frames_loc_after=2262 frames_outDegree_before=139 frames_outDegree_after=135 connection_fanIn=146
