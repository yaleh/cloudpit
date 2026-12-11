---
id: codebuddy-replay-tool-frame-collapse
title: codebuddy chat.subscribe 重放按 toolCallId 折叠后下发，或让客户端对 seq 重放帧走幂等路径
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-tool-row-upsert
---
## Proposal

本任务处理 WS 订阅重放的幂等性；两条等价路径二选一（在 Evidence 写清选择）：**后端**改 `server/modules/websocket/`，遵循 `.agents/skills/backend-module-standards`；**前端**改 `src/modules/chat-session/`，遵循 `.agents/skills/frontend-module-standards`。不得两处各折一次导致丢帧。

### 现场读数（MCP 浏览器，2026-12-11）

- `initScript` 挂 WS 帧记录器后，在 `chat_subscribed` 之后的 15 秒窗口（02:38:50–02:39:05）收到 **6134 帧**：`thinking` 3631、`loading_progress` 956、`stream_end` 592、`tool_use` 517 帧只有 **77 个不同 id**、`tool_result` 75、`status` 206、`stream_delta` 4；单个 `chatcmpl-tool-8824cf57168e383c` 重复 **19** 次，每工具 3–19 帧。到 02:39 前后累计 6811+ 帧。
- `server/modules/websocket/services/dispatch/chat-websocket.service.ts:1277-1282`：`if (isProcessing) { for (const event of chatRunRegistry.replayEvents(sessionId, lastSeq, requestedRunId)) sendJson(ws, event); }`，注释明确「Replay only for RUNNING runs… Completed runs are fully persisted… replaying them would duplicate messages the history fetch already returned」。
- `server/modules/websocket/services/dispatch/chat-run-registry.service.ts:1348-1355`：`replayEvents` 就是 `run.events.filter(event => typeof event.seq === 'number' && event.seq > effectiveAfterSeq)`，**逐帧返回、不按工具去重**；`effectiveAfterSeq` 在 `runId` 不匹配时归 0（跨 run 游标语义由 `gap-chat-subscribe-cursor-needs-run-identity` 钉住）。
- 客户端 `useChatRealtimeHandlers.ts:361-370` 只对带 `seq` 的帧更新 `lastSeqRef`；`:396-400` 在 `chat_subscribed` ack 上 `reconcileReplayCursorOnAck`；重放帧与实时帧走同一条 `appendRealtime`（`:568`）路径，没有「这是补发帧」的幂等标记。
- 长回合 mid-stream 打开/重连页面 ⇒ 几千帧一次性灌进 `appendRealtime`（`useSessionStore.ts:1697-1703` 纯 append + 500 截断），与 `codebuddy-tool-row-upsert` 的重复行直接叠加；这也是 `Showing 355 of 314` / work segment 150 行的重要放大项。

### 实现边界

1. **后端路径**：在 `replayEvents`（或 `chat.subscribe` 重放循环之前）按 `toolCallId` 折叠 `run.events`——同一 `toolCallId` 的预览/进度 `tool_use` 帧只保留最终态，终结 `tool_result` 保留；`thinking`/`stream_delta`/`status`/`complete` 等非工具帧逐帧原样保留（现有 agy 折叠与游标语义不得回归）。`seq`/`runId`/`lastSeq`/`requestedRunId` 语义不变：折叠后的帧仍携带其原 `seq`，使 `lastSeqRef` 高水位不倒退。
2. **前端路径**：给带 `seq` 且 `seq <= 已见高水位` 的重放帧走幂等路径（按 `toolCallId`/`id` upsert 到 store，不重复触发 UI 副作用如 `onSessionProcessing`/permission 卡片/通知），并在 `chat_subscribed` ack 的 cursor reconcile 后清空/校正该标记；不得把正常的实时帧误判为重放。
3. 折叠/幂等必须以 `toolCallId`（`id`/`toolId`）为键，不得按 `toolName`（大量同名为 `DeferExecuteTool` 的不同调用）；终结帧不得丢，否则工具行永远 Running。
4. 不得新增 provider-id 分支在 `providers/list/` 之外；共享定义按一处/多处规则落位；新增状态归既有 owner（`ChatRunRegistry` / `SessionStore`），不新增模块级 mutable binding。

<!-- dedup-ref -->
- 与 `gap-chat-subscribe-cursor-needs-run-identity`（done）不同：那条修 seq 跨 run 重来导致重订阅补不回帧；本条修**重放帧本身逐帧重复**（游标正确时仍会重复）。
- 与 `gap-chat-unviewed-session-raw-delta-fragments`（done）不同：那条是 live `stream_delta` 逐 token 缓冲归约；本条是 subscribe 补发序列的工具帧折叠。
- 与 `codebuddy-tool-row-upsert`（前端）互补：那条改 `appendRealtime` 的落地形状，本条减少灌进来的帧数/打上幂等标记；`depends_on` 串行。
- 与 `gap-session-hosts-per-run-frame-parity`（done）/`gap-activity-heartbeat-frame-crashes-realtime-merge`（done）不同：那两条管 per-run 帧序列契约与心跳帧不进 realtime merge；本条管重放序列的工具帧。
- 机制 grep：按 `replayEvents` 折叠、`seq` 重放幂等、`chat.subscribe` 重放在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] 后端路径：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-run-registry.test.ts`（或精确新文件）exit 0：构造一个 run 的 `events`，其中某 `toolCallId` 有 19 个 `tool_use` 帧 + 1 个 `tool_result`，断言 `replayEvents` 对该 id 只下发 1 个最终态 `tool_use` + 1 个 `tool_result`，且非工具帧数量与原序列逐字相同。
- [x] 游标臂：折叠后的帧仍带原 `seq`、`runId` 不匹配时 `effectiveAfterSeq=0` 不变；`lastSeq` 只增不减的语义与 `gap-chat-subscribe-cursor-needs-run-identity` 的判据全绿；不同 `toolCallId` 同 `toolName` 不互相折叠。
- [x] 前端路径（若选）：`src/modules/chat/tests/` 的精确判据断言相同 `seq` 的重放帧只落一组工具行、不重复产生审批卡/通知，且正常实时帧不受影响；在 Evidence 标明未走后端路径。
- [x] 回归臂：`chat-websocket` 与 `chat-run-registry` 既有判据、`gap-session-hosts-per-run-frame-parity`、`per-run-frame-scenarios`、`chat-control-wiring` 全绿；`npm run typecheck` exit 0。
- [x] 静态门：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`、`frontend-import-cycle-budget` 全绿；无新 provider-id 分支、无新增模块级 mutable binding；oversize 基线无 RECORDED CHANGE 不得上调。
- [x] 负控制：临时关掉折叠/幂等分支，AC1（或前端等价臂）必须红；恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 codebuddy resident 回合进行中，在 MCP 浏览器里**新开一个标签页/重连**订阅同一会话，用与修复前相同的 WS 帧记录器读 15 秒窗口：贴出帧总数、`tool_use` 帧数与不同 `toolCallId` 数的前后对比（修复前 6134 / 517 / 77），并证明 `Showing X of Y messages` 不再反超、work segment 行数回落到与真实工具调用数相当；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则写明。仅单测绿不算完成。

## Evidence

### 实现选择（AC「二选一」）

选**后端路径**：`chat.run` 的 `replayEvents` 在返回 `seq > effectiveAfterSeq` 的窗口上调用新的纯折叠函数 `collapseReplayedToolUseFrames`（`server/modules/websocket/services/dispatch/chat-run-replay-fold.ts`，59 行叶子模块），以 `NormalizedMessage.toolId`（provider 的 `toolCallId`）为键，只保留每个 tool call 的最后一个 `tool_use` 帧；`tool_result` 与 `thinking`/`stream_delta`/`status`/`complete` 等非工具帧逐帧原样保留。未走前端幂等路径（未改 `src/` 任何文件）；`chat-websocket.service.ts` 的重放循环只消费 `replayEvents` 返回值，本树 diff 为空——声明在 Touches 内但无需改动。

### AC1 — 同一 toolCallId 的多帧折叠

- 命令：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-run-registry.test.ts` → `tests 16 / pass 16 / fail 0`。
- 用例：一个 `chatcmpl-tool-8824cf57168e383c` 的 19 个 `tool_use` 帧（预览→多个进度）+ 1 个终结 `tool_result`，中间夹 1 个 `stream_delta`。折叠后该 id 恰 **1 个 `tool_use`**（`toolInput={attempt:18}`，即最终态）**+ 1 个 `tool_result`**；非工具帧逐字相同：`[thinking, stream_delta, tool_result, status]` 的 `content/status` 为 `['planning the call', 'progress prose', 'call finished', 'ready']`。
- 折叠后的帧仍带原 `seq`：replay seq 序列 `[1, 12, 21, 22, 23]`，保留的 `tool_use.seq=21`、`runId=run.runId`，`max(seq)=run.lastSeq`。

### AC2 — 游标臂

- 折叠帧保留原 `seq`/`runId`（见 AC1）。
- `runId` 不匹配 ⇒ `effectiveAfterSeq=0` 不变：`replayEvents(sid, 5, 'some-other-run')` 的 seq 序列 `[2, 4, 5, 6]`（含两个 call 的最终态）。
- 窗口内游标：`replayEvents(sid, 3)` → `[tool_use(4), tool_result(5), tool_result(6)]`（该 call 在窗口内的最新态照常补发，正是 upsert 需要的）。
- 不同 `toolCallId` 同 `toolName='DeferExecuteTool'` 不互相折叠：`[['call-a', {n:2}], ['call-b', {n:4}]]`。
- 既有游标判据全绿：`a cursor recorded against an earlier run replays the current run from its start`、`chat-run-by-id` 的 `(e) replayEvents returns the same frames it did before this task`。

### AC3 — 前端路径未走

未走前端路径（后端实现已由单测 + 真实 resident 回合双证）；`src/` 无 diff，故 AC3 的「若选」条件不触发。

### AC4 — 回归臂

- `chat-run-registry.test.ts` 16 + `chat-run-by-id.test.ts` + `session-host-per-run-parity.test.ts`（`per-run-frame-scenarios` 驱动）+ `chat-control-wiring.test.ts`：合并 develop 后同一命令 → `tests 31 / pass 31 / fail 0`。
- `npm run typecheck`（根 / server / scripts 三个 tsconfig）→ exit 0。

### AC5 — 静态门

- `architecture-ratchet.test.ts` → `tests 6 / pass 6 / fail 0`。`chat-run-registry.service.ts` 保持 **1436 行 = 基线 1436**（把折叠逻辑抽到同目录新叶子模块后未上调；未写 RECORDED CHANGE）；新文件 `chat-run-replay-fold.ts` 59 行 < 800；`new Map` 在函数作用域内，非模块级 mutable binding；无 provider-name 分支、`smallHelperCopies` 无 delta。
- `server-import-cycle-budget.test.ts` + `frontend-import-cycle-budget.test.ts` → `tests 35 / pass 35 / fail 0`（含 `server/modules/websocket` 无文件级环、`server/shared/types` 无环）。
- `npm run typecheck` exit 0。

### AC6 — 负控制

- 临时在 `chat-run-replay-fold.ts` 的折叠 `return events.filter(...)` 前插入 `return events; // NEGATIVE CONTROL (temporary): folding disabled.` 后重跑 AC1 判据：**AC1 红于 `one tool call replays as one tool_use frame`，AC2 红于 `each call folds to its own final state`**（`tests 16 / pass 14 / fail 2`）。
- 用备份恢复（`sha256 f682ebdd64a9ef6447c304a561c8bafb8da1adf0b99f44b8619a3dd27d8a2961`）后 16/16 全绿。
- 变异 diff：`+  return events; // NEGATIVE CONTROL (temporary): folding disabled.`（插在 `return events.filter((event, index) => {` 之前）。

### DoD — 真实 codebuddy resident 回合 + 中途重连重放

- 环境：本 worktree `npm run build` 产出的 `dist-server`（`build-info.json` gitSha=`d4f135f4b210ecd93c0ba709e1df49ad4c682ee9`，`/health.buildSha` 与 HEAD 一致），随机 loopback 端口、私有 HOME/DB，复制操作员 CodeBuddy 凭据到私有 HOME（未改真实 profile），`codebuddy 2.190.0`，`lifecycleMode=resident`。
- 回合：一条含 6 个顺序 Bash 调用（`echo REPLAY_STEP_<n>_<nonce>`）的 prompt，真实 Chromium 页面在 composer 发送。
- WS 帧记录器（真实 wire 协议，两个 raw `ws` 客户端）：观察者 A 在回合开始前订阅（未折叠的实时观众）；重连 B 在回合进行中带 `lastSeq=0` 重新订阅，收到同步重放 burst。
- **重放窗口（`seq <= ack.lastSeq=47`）**：**41 帧**；`tool_use` **2 帧**；不同 `toolCallId` **2 个**（每 call 恰 1 帧）；`tool_result` **1**；kinds `{status:6, thinking:23, stream_end:9, tool_use:2, tool_result:1}`。
- **同一 buffered prefix 的未折叠实时读数**（观察者 A，`seq <= 47`）：47 帧；`tool_use` **8 帧**；不同 id 2 个（5 + 3）；`tool_result` 1。**折叠 8 → 2，oneFramePerCall=true，replayIsSubsequence=true**。
- 15 秒实时窗口（观察者 A，未折叠）：74 帧；`tool_use` 22；不同 id 5。对照立案读数「15 秒 6134 帧 / 517 tool_use / 77 id」：重放不再逐帧灌入。
- 真实页面（回合 settle 后）：`data-work-segment-count=7`、`data-work-segment-running=false`，transcript 每个 Bash step 一行（`Bash / echo REPLAY_STEP_6_… 7 7.5s`），`.chat-message=3`；6 次真实工具调用折叠为 1 个 work segment 7 行，而非每帧一行。`Showing X of Y` 头部未渲染——该头部仅在 persisted total > `SESSION_MESSAGES_PAGE_SIZE=20` 时绘制，本验收回合是短会话（total < 20），故该读数在此回合不存在，未伪造。
- `scripts/scenarios/` 无 codebuddy 场景（仅 agy/composer），故未跑 `ui-scenario`。
- 产物（仓库外，避免 fan-in 清理 worktree 的 gitignored 文件）：`/data/home/yale/work/codebuddy-replay-tool-frame-collapse-dod/turn-settled.png`、`readings.json`、`ws-frames-replay.jsonl`、`ws-frames-live.jsonl`、`run-*/server.log`。

## ADR-007 暗轴读数

该轴仍暗,理由:本任务只改 WS 重放窗口的纯折叠函数并新增一个同目录叶子模块，未改变 archguard L_D/L_G 层依赖读数；静态门（architecture-ratchet / import-cycle budgets）在 Evidence AC5 给出实测绿。

## Touches

- tasks/codebuddy-replay-tool-frame-collapse.md (self)
- server/modules/websocket/services/dispatch/chat-run-registry.service.ts (后端路径)
- server/modules/websocket/services/dispatch/chat-run-replay-fold.ts (new，重放窗口按 toolCallId 折叠的纯函数)
- server/modules/websocket/services/dispatch/chat-websocket.service.ts (后端路径)
- server/modules/websocket/tests/chat-run-registry.test.ts (后端判据：折叠臂)
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts (前端路径)
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx (前端路径判据：幂等臂)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)
