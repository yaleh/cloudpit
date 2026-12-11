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

- [ ] 后端路径：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/chat-run-registry.test.ts`（或精确新文件）exit 0：构造一个 run 的 `events`，其中某 `toolCallId` 有 19 个 `tool_use` 帧 + 1 个 `tool_result`，断言 `replayEvents` 对该 id 只下发 1 个最终态 `tool_use` + 1 个 `tool_result`，且非工具帧数量与原序列逐字相同。
- [ ] 游标臂：折叠后的帧仍带原 `seq`、`runId` 不匹配时 `effectiveAfterSeq=0` 不变；`lastSeq` 只增不减的语义与 `gap-chat-subscribe-cursor-needs-run-identity` 的判据全绿；不同 `toolCallId` 同 `toolName` 不互相折叠。
- [ ] 前端路径（若选）：`src/modules/chat/tests/` 的精确判据断言相同 `seq` 的重放帧只落一组工具行、不重复产生审批卡/通知，且正常实时帧不受影响；在 Evidence 标明未走后端路径。
- [ ] 回归臂：`chat-websocket` 与 `chat-run-registry` 既有判据、`gap-session-hosts-per-run-frame-parity`、`per-run-frame-scenarios`、`chat-control-wiring` 全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts`、`server-import-cycle-budget.test.ts`、`frontend-import-cycle-budget` 全绿；无新 provider-id 分支、无新增模块级 mutable binding；oversize 基线无 RECORDED CHANGE 不得上调。
- [ ] 负控制：临时关掉折叠/幂等分支，AC1（或前端等价臂）必须红；恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 codebuddy resident 回合进行中，在 MCP 浏览器里**新开一个标签页/重连**订阅同一会话，用与修复前相同的 WS 帧记录器读 15 秒窗口：贴出帧总数、`tool_use` 帧数与不同 `toolCallId` 数的前后对比（修复前 6134 / 517 / 77），并证明 `Showing X of Y messages` 不再反超、work segment 行数回落到与真实工具调用数相当；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则写明。仅单测绿不算完成。

## Touches

- tasks/codebuddy-replay-tool-frame-collapse.md (self)
- server/modules/websocket/services/dispatch/chat-run-registry.service.ts (后端路径)
- server/modules/websocket/services/dispatch/chat-websocket.service.ts (后端路径)
- server/modules/websocket/tests/chat-run-registry.test.ts (后端判据：折叠臂)
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts (前端路径)
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx (前端路径判据：幂等臂)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)