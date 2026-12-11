---
id: codebuddy-tool-row-upsert
title: codebuddy 工具行去重：appendRealtime 按 id/toolId + kind 对同一工具的多帧 upsert（前端）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

本任务只改 `src/` 下前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、共享定义按一处/多处落位、测试放 owning module 的 `tests/`、有生命周期/多写者的状态归 React-free owner、复用 `createExternalStore`/`createBoundedLru`/`Clock`、不得在 hook/component 塞业务规则）。后端帧形状不改（另见 `codebuddy-tool-identity-parity`）。

### 现场读数（MCP 浏览器，2026-12-11，:3001 会话 `cb4cc44a-…`）

- 头部 `Showing 116 of 284` → `121` → `169` → `199` → **`355 of 314`**（shown 反超 total）→ 一次 history 抓取后 `245 of 348`；展开的 work segment `data-work-segment-count=150`，150 个 `.chat-message`，其中 72 个空文本行、`DeferExecuteTool…` 组重复 ×10、`Thought for a few seconds` ×8。
- `initScript` 挂 WS 帧记录器后，15 秒窗口（02:38:50–02:39:05）收到 6134 帧：`thinking` 3631、`loading_progress` 956、`stream_end` 592、**`tool_use` 517 帧只有 77 个不同 id**，单个 `chatcmpl-tool-8824cf57168e383c` 重复 **19** 次，每工具 3–19 帧。
- 落盘 transcript 干净：180 条 `function_call`、179 条 `function_call_result`，`callId` 全唯一；REST 回包（reqid=461）每条 `tool_use` 为 `id=tool_use_<uuid>`、`toolId=chatcmpl-tool-…`、内嵌 `toolResult`，一条工具一行。

### 根因（本任务负责的那一跳）

- `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:500-512` 对每个 `tool_call`/`tool_call_update` 都 `advanceSegment()` 并 `normalizeCodebuddyAcpUpdate()` 后 `writer.send()`；`codebuddy-acp-normalize.ts:341-400` 把每帧都做成 `id = toolCallId` 的 `NormalizedMessage`。其注释写「`id = toolCallId` makes the client update that row rather than append a second one」，`codebuddy-provider-m2-resident-acp.md:24` 也写「按 toolCallId upsert，不产生两条消息」——**客户端并不存在这个 upsert**。
- `useChatRealtimeHandlers.ts:568` 把所有帧交给 `sessionStore.appendRealtime`；`src/modules/chat-session/hooks/useSessionStore.ts:1697-1703` 是纯 `let updated = [...slot.realtimeMessages, normalizedMessage]`（仅 `MAX_REALTIME_MESSAGES=500` 截断）。它只对带 `blockKey` 的 `text`(:1659-1675) 与 `thinking`(:1682-1696) 做折叠，工具行没有任何按 id/toolId 的合并。
- `computeMerged` (:816-873) 只用 `serverIds.has(message.id)` 精确 id 去重，`dedupeAdjacentAssistantEchoes` (:362-440) 只折叠 assistant 文本；live 工具行 id=`chatcmpl-tool-…` 与历史 `tool_use_<uuid>` 永不等，故在两次 history 抓取之间重复持续存在。

### 实现边界

1. 在 `appendRealtime` 增加工具行 upsert：以 `id`（即 `toolCallId`）优先、`toolId` 为回退键，并按 `kind` 区分 `tool_use` 与 `tool_result`；同键的预览/进度帧合并到已有行（后到字段胜、保留首次 timestamp 与既有 `blockKey`/身份），终结帧以 `tool_result` 落定同一实体。不得把同一 `tool_use` 与其 `tool_result` 合成一行而丢掉 result 行——渲染侧靠两者配对出 `Output`。
2. 不同 `toolCallId`、同 `toolName`（大量 `DeferExecuteTool`）必须各自成行，不得按名字或内容前缀误合并；agy/claude 的工具帧不得被新规则改变（可用 provider 或帧形状判定，但不得在组件里按 provider-id 分支；store 内用能力/帧形状数据表达）。
3. `appendRealtime` 已有的 `text`/`thinking` 折叠、`MAX_REALTIME_MESSAGES` 截断、`notify`/`recomputeMergedIfNeeded` 调用与 change-guard 语义保持；新增状态仍归 store 这个 owner，不新增模块级 mutable binding、不手写 external store。
4. 若 `computeMerged` 侧的 `toolId` 归并被选为配套修法，必须与 upsert 同一判据验证且不引入二次合并（与 `codebuddy-tool-identity-parity` 的后端路径二选一，在 Evidence 写清选择）。

<!-- dedup-ref -->
- 与 `gap-chat-unviewed-session-raw-delta-fragments`（done）不同：那条把非查看会话的 `stream_delta` 逐 token 落行（400 行/132 消息）改成缓冲归约；本条处理**工具帧**的 upsert，且是查看中的同一会话。
- 与 `gap-agy-acp-thought-rows-one-per-chunk`（done）不同：那条折叠 `agent_thought_chunk` 一帧一行的 thinking；本条是 tool 行。
- 与 `gap-agy-acp-turn-row-granularity-mismatch`（done）/`gap-chat-stream-block-join-by-key`（done）不同：那两条按 `blockKey`/回合身份处理正文 live 与历史粒度；本条按 `toolCallId` 处理工具行。
- 与 `codebuddy-tool-identity-parity` 互补：那条让历史行 id 同构，本条让 live 帧不再自我复制；两者都做才闭合。
- 机制 grep：按 `appendRealtime` upsert / `toolCallId` 合并 / `id = toolCallId` 在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] 新增精确判据（建议 `src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx`）exit 0：用真实 `useSessionStore` 的 `appendRealtime` 喂入同一 `toolCallId` 的 19 帧（预览→多个 `tool_call_update` 进度→终结 `tool_result`），断言 `getMessages(sid)` 中该 id 的工具实体恰为 **1 个 `tool_use` + 1 个 `tool_result`**，后到字段生效、首次 timestamp 保留；不是「只看有调用」而是逐行读数。
- [ ] 隔离臂：两个不同 `toolCallId`、同 `toolName='DeferExecuteTool'` 各 5 帧，断言恰 2 组工具实体、顺序与到达序一致；不得按名字/内容误合并。
- [ ] 回归臂：现有 `text`/`thinking` 折叠（`unviewedSessionStreamAccumulation.test.tsx`、`gap-agy-acp-thought-rows` 相关判据）、`MAX_REALTIME_MESSAGES` 截断、`computeMerged`/`dedupeAdjacentAssistantEchoes` 相关 store 判据、`claude`/`agy` 工具行判据全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`frontend-import-cycle-budget` 全绿；新增 import 全为 `@/`、无新 `interface`、无新增模块级 mutable binding、无 provider-id 分支进组件；新增状态声明带必要性注释。
- [ ] 负控制：临时把 upsert 分支换回纯 append，AC1 必须红于「一个 id 只剩一组工具行」，恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 codebuddy resident 回合 + 真实页面（AGENTS.md UI 验证条款）：在 MCP 浏览器中打开该会话、亲手走一轮含多次 `DeferExecuteTool` 的回合，读 `Showing X of Y messages` 与展开后的 work segment 行数，证明**整个回合过程中 shown 不再反超 total**、同一 `toolCallId` 只画一组工具行；对照修复前的 `355 of 314` / 150 行读数。截图存 `tmp/` 并贴进 Evidence；若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图，无场景则写明。遵守 frontend-module-standards 的「Verify the result」十一条；仅单测绿不算完成。

## Touches

- tasks/codebuddy-tool-row-upsert.md (self)
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx (new，或既有精确 store 判据文件)
- src/modules/chat-transcript/utils/transcript/grouping/messageKeys.ts (仅当工具实体合并需复用既有 identity helper)