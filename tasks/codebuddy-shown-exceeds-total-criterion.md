---
id: codebuddy-shown-exceeds-total-criterion
title: 把 shown > total 做成可断言判据：以 unviewedSessionStreamAccumulation.test.tsx
  为模板，用真实 codebuddy 回合帧回放驱动
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-tool-row-upsert
  - codebuddy-tool-identity-parity
  - codebuddy-replay-tool-frame-collapse
---
## Proposal

本任务是**判据/回归门**（前端测试与可选场景，遵循 `.agents/skills/frontend-module-standards`：`@/` 导入、`type` 不用 `interface`、测试放 owning module 的 `tests/`、有生命周期状态归 React-free owner、不新增模块级 mutable binding）。它不修产品代码，但把前三条修复的效果钉成机械读数。

### 模板与现场读数

- 模板 `src/modules/chat/tests/unviewedSessionStreamAccumulation.test.tsx`：其注释逐字记录同类缺陷「the list header read "Showing 400 of 132 messages" — 132 messages drawn as 400 rows」，以及「the reconciliation that drops superseded realtime rows compares whole texts… so the fragments lasted until a page reload rebuilt the store」。它用 `renderHook` 拿真实 `useSessionStore` + `useChatRealtimeListeners`，以 `dispatch(event)` 回放帧，并用 `rowsOf(store, sessionId)` **断言行本身与内容**，而不是断言 handler 调用次数；用 `vi.useFakeTimers()` 与 `FLUSH_BUDGET_MS` 控制 flush。同一形状的判据可复用到本任务。
- MCP 浏览器实测（2026-12-11，:3001，`cb4cc44a-…`）：`Showing 116 of 284` → `121` → `169` → `199` → **`355 of 314`** → 一次 history 抓取后 `245 of 348` → `399 of 357`；展开 work segment `data-work-segment-count=150`，150 个 `.chat-message`、72 空文本行、`DeferExecuteTool…` 组 ×10。用户观察的 `Showing 282 of 245 messages` 同型。
- `shown` = `chatMessages.length`（`src/modules/chat/ChatInterface.tsx:1477` 传给 `ChatMessagesPane` 的 `sessionMessagesCount`），`total` = store 的 `slot.total`（`src/modules/chat/transcript/ChatMessagesPane.tsx:678` 的 `t('session.messages.showingOf')`）。
- 真实帧回放语料可用：WS 帧记录器在 15 秒窗口抓到的 6134 帧（`thinking` 3631、`stream_end` 592、`tool_use` 517/77 个不同 id、单 id 最多 19 帧），与落盘 transcript `01a26071-….jsonl`（180 `function_call`、179 `function_call_result`、`callId` 全唯一）；也已有 `docs/evidence/codebuddy-permission-always-allow/acp-frames.log` 与 `ws-frames.jsonl` 作为既有证据格式先例。

### 实现边界

1. 新增精确判据（建议 `src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx`）：从一段**真实 codebuddy 回合**录制的 WS 帧切片建夹具（放 `src/modules/chat/tests/fixtures/codebuddyShownExceedsTotal.ws-frames.json`，具名、可复跑，记录采集时间/会话/帧数；不得手写凭空编的「19 帧」），经真实 `useChatRealtimeHandlers`/`useSessionStore` 回放，同时喂入同一回合的 REST 历史页。
2. 断言 `merged.length <= slot.total`（即 `shown` 不反超 `total`）、每个 `toolCallId` 只画一组 `tool_use`+`tool_result`、`toolName` 相同但 `toolId` 不同的调用各自成行、`text`/`thinking` 行不被误折；按 `rowsOf` 的形状给逐行读数，失败时输出行 id 与数量而非仅布尔。
3. 回放时间线要覆盖「无 history 抓取」窗口（重复最容易残留的地方）与「一次 fetch/bridge-latest 之后」两个时刻，复现修复前 `355 of 314 → 245 of 348` 的跳变并证明修复后不再出现。
4. 负控制：临时屏蔽 `codebuddy-tool-row-upsert` / `codebuddy-tool-identity-parity` / `codebuddy-replay-tool-frame-collapse` 任一产物，判据必须红于「shown > total」或「同一 toolCallId 多行」。
5. 若 `scripts/scenarios/` 有可用斜杠/回合场景，同时挂一条场景臂；不得把 feature 判据放进 `src/shared/tests/`（frontend standards「Test within the owner」）。

<!-- dedup-ref -->
- 与 `gap-chat-unviewed-session-raw-delta-fragments`（done，其判据即本任务模板）不同：那条断言非查看会话的 stream_delta 归约成一行；本条断言 shown/total 与工具行身份的整回合读数，并用 codebuddy 真实帧语料。
- 与 `gap-agy-acp-turn-row-granularity-mismatch`（done）/`gap-chat-stream-block-join-by-key`（done）不同：那两条是正文 blockKey/回合身份的判据；本条是计数与工具身份。
- 与 `codebuddy-tool-row-upsert` / `codebuddy-tool-identity-parity` / `codebuddy-replay-tool-frame-collapse` 互补：那三条改产品代码，本条只钉住结果；`depends_on` 串行，判据在其之前必须红。
- 与 `session-store-window-model`（done）/`gap-edit-replacement-window-shift-red`（done）不同：那两条管绝对序号窗口与窗口平移后的 replacement 行；本条管帧级重复造成的 shown 反超。
- 机制 grep：按 `shown > total` 判据、`Showing` 计数断言、codebuddy 帧回放夹具在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] `npx vitest run src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx` exit 0：回放夹具（真实帧切片，夹具里写明 6134 帧 / 77 个不同 toolCallId / 单 id 19 帧等采集读数）后断言 `merged.length <= slot.total`、每个 `toolCallId` 恰一组工具行、同 `toolName` 不同 `toolId` 各自成行；输出逐行 id 与计数。
- [ ] 红态基线：在修复前形状（纯 append + 历史 uuid id + 逐帧重放）下该判据必须红，且失败信息是「shown=…/total=…」与「同一 toolCallId 出现 N 行」的可读读数，不是布尔断言。
- [ ] 两时刻臂：无 history 抓取窗口与一次 `fetch`/`refreshLatest` 之后都满足不反超；复现并钉死修复前 `355 of 314 → 245 of 348` 的跳变不再出现。
- [ ] 回归臂：`unviewedSessionStreamAccumulation.test.tsx`、`turnEchoMembership.test.ts`、`session-store-window-model` 相关判据、`codebuddyToolRowUpsert` 判据全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`frontend-import-cycle-budget` 全绿；新增 import 全为 `@/`、无新 `interface`、夹具不是手写臆造帧、无新增模块级 mutable binding。
- [ ] 负控制：分别临时屏蔽三条修复的产物，判据必须红；恢复后 4 条全绿，三次变异 diff 写入 Evidence。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：在 MCP 浏览器里打开该 codebuddy 会话、跑一轮含多次 `DeferExecuteTool` 的回合并中途重连，读 `Showing X of Y messages`、展开 work segment 行数与 WS 帧计数，贴出与修复前 `355 of 314` / 150 行 / 6134 帧/15s 的对比；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 存在可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend-module-standards 的「Verify the result」十一条；仅单测绿不算完成。

## Touches

- tasks/codebuddy-shown-exceeds-total-criterion.md (self)
- src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx (new)
- src/modules/chat/tests/fixtures/codebuddyShownExceedsTotal.ws-frames.json (new)
- src/shared/tests/wireContractTypeSync.test.ts (仅当夹具形状镜像 wire)
- scripts/ui-scenarios/codebuddy-shown-exceeds-total.json (new)
- scripts/suite-duration-baseline.tsv (若新增测试文件)