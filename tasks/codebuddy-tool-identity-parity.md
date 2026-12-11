---
id: codebuddy-tool-identity-parity
title: codebuddy live/历史工具身份同构：历史 tool_use/tool_result 行 id 取 callId，或
  computeMerged 按 toolId 归并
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

本任务以**后端路径为主**（`server/` 下代码遵循 `.agents/skills/backend-module-standards`：模块归属 `server/modules/providers/list/codebuddy/sessions/`、跨模块只经 `index.ts`、共享定义落 `server/shared/`、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 之外新增 provider-id 分支）。若 owner 选前端备选路径（`computeMerged` 按 `toolId` 归并），那是 `codebuddy-tool-row-upsert` 的 store 侧同一处，必须在 Evidence 写清选择且不得两处同时改出二次合并。

### 现场读数（MCP 浏览器，2026-12-11）

- 落盘 transcript `~/.codebuddy/projects/data-home-yale-work-claudecodeui/01a26071-….jsonl`：180 条 `function_call`、179 条 `function_call_result`，`callId` 形如 `chatcmpl-tool-8c359979a1fd8beb`，**180/180 唯一**。
- 历史读面（`server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts:251-300`）：`function_call` → `tool_use` 只给 `toolId: callId`，**不传 id**；`function_call_result` → `tool_result` 同样不传 id；`id` 由 `createNormalizedMessage` 生成（`tool_use_<uuid>` 等）。REST 回包实测（reqid=461）：`id=tool_use_8805a8f1-…`、`toolId=chatcmpl-tool-a2040569a6407b03`、内嵌 `toolResult`。
- live 读面（`codebuddy-acp-normalize.ts:341-400`）：`tool_call`/`tool_call_update` 帧一律 `id: toolCallId` = 同一个 `chatcmpl-tool-…`（与 transcript `callId` 实测同形）。
- `src/modules/chat-session/hooks/useSessionStore.ts:816-873` 的 `computeMerged` 只用 `serverIds.has(message.id)` 精确 id 去重，`dedupeAdjacentAssistantEchoes` (:362-440) 只折叠 assistant 文本；两者身份不同构 ⇒ 不命中。唯一能回收的是 `pruneRealtimeSupersededByServer` (:575-579) 的 `toolId` 相等剪枝，且只在 `fetch`/`refreshLatest`/`jumpToLatest` 三处调用（`:1328, :1428, :2200`）——这解释了「两次 history 抓取之间重复存在、刷新后 `355 of 314 → 245 of 348` 立即消失」。`Showing 282 of 245 messages`（用户观察）同型。

### 实现边界

1. 在 `normalizeCodebuddyTranscriptRow` 给 `function_call` 的 `tool_use` 行与 `function_call_result` 的 `tool_result` 行显式传 `id`（取 `callId` 或其稳定派生，如 `codebuddy-tool-<callId>`，并在 Evidence 写清格式），使 REST 行与 live 行可精确 id 匹配；`tool_use` 与 `tool_result` 的 id 不得相同（否则两者折成一条、丢 `Output`），需带 kind 后缀或由 `createNormalizedMessage` 的既有形状保证。
2. id 必须**跨页稳定**：同一 `callId` 在 `?limit=20&offset=0` 与 `?limit=50&offset=24` 等不同窗口读到同一 id；不得与 `message`/`reasoning` 行的 `id` 命名空间冲突（用户行的 `id` 是 edit/fork 地址）。
3. 等价备选：若选 `computeMerged` 按 `toolId` 归并，则在 `src/modules/chat-session/hooks/useSessionStore.ts` 增加纯判据可读的归并臂，断言「同 `toolId` 的 live `tool_use` 与 server `tool_use` 只留一行」且不得把同 `toolName` 不同 `toolId` 的两条工具误折。
4. 无论哪条路径，都要让 `pruneRealtimeSupersededByServer` 与 `computeMerged` 的组合在**无 history 抓取**时也成立（由 `codebuddy-shown-exceeds-total-criterion` 的帧回放判据钉住）。
5. 不得新增 provider-id 分支；若该身份规则要覆盖多个 provider，用 `IProvider*` capability facet / 策略对象表达。

<!-- dedup-ref -->
- 与 `gap-agy-history-turn-block-identity`（done）同型但不同物：那条给 agy 历史 assistant 行赋 `agy-<sid>-<turn>-<segment>` 的 `blockKey` 回合身份；本条是 codebuddy 工具行的 `callId` 身份。
- 与 `gap-agy-acp-turn-row-granularity-mismatch`（done）不同：那条修 live 正文与历史正文的粒度；本条修工具行身份。
- 与 `codebuddy-tool-row-upsert`（前端）互补：那条让 live 帧不再自我复制，本条让 live 与历史能被同一个去重规则认出。
- 与 `codebuddy-provider-m2-resident-acp`（done）不同：M2 建 resident driver/归一化与「按 toolCallId upsert」的客户端假设；本条修历史读面的 id 形状。
- 机制 grep：按 `callId` 作 id、`toolId` 归并、`computeMerged` 工具行在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-sessions.test.ts`（或该模块精确判据文件）exit 0：新臂用真实 `function_call`/`function_call_result` 行调 `normalizeCodebuddyTranscriptRow`，断言 `tool_use`/`tool_result` 行的 `id` 为 `callId` 的稳定派生且两者不同，`toolId` 仍等于 `callId`，`toolResult` 内容不变。
- [ ] 跨页稳定臂：同一 `callId` 经两次不同 offset/limit 的会话消息读面都得到同一 id；用户 `message` 行的 `id` 与 `transcriptAnchorId` 不受影响。
- [ ] 若选备选路径：`src/modules/chat/tests/` 的精确 store 判据断言同 `toolId` 只留一行、不同 `toolId` 同 `toolName` 仍两行，并在 Evidence 标明未走后端路径。
- [ ] 回归臂：`codebuddy-real-app-acceptance`、`codebuddy-model-catalog`、`codebuddy-edit-resend-rewind`、`turnEchoMembership.test.ts`、`session-store-window-model` 相关判据全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；oversize 基线无 RECORDED CHANGE 不得上调；无新 provider-id 分支。
- [ ] 负控制：临时去掉新 id 赋值（或去掉 `computeMerged` 的 toolId 归并），`codebuddy-shown-exceeds-total-criterion` 的帧回放判据必须红；恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 app 的隔离实例 + 真实 codebuddy 会话：读 `GET /api/providers/sessions/<id>/messages?limit=20&offset=0` 与另一个窗口的回包，贴出同一 `callId` 在两侧 `id`/`toolId` 的逐行读数；再在真实页面一轮含工具调用的回合中证明不再出现「同一次工具调用画两行」且 `shown` 不反超 `total`。与修复前 `355 of 314` / work segment 150 行读数对比。贴出 API 回包、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条；仅单测或仅改常量不算完成。

## Touches

- tasks/codebuddy-tool-identity-parity.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts (精确判据文件)
- src/modules/chat-session/hooks/useSessionStore.ts (仅当选 computeMerged 备选路径)
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)