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

- [x] `npx vitest run src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx` exit 0：回放夹具（真实帧切片，夹具里写明 6134 帧 / 77 个不同 toolCallId / 单 id 19 帧等采集读数）后断言 `merged.length <= slot.total`、每个 `toolCallId` 恰一组工具行、同 `toolName` 不同 `toolId` 各自成行；输出逐行 id 与计数。
- [x] 红态基线：在修复前形状（纯 append + 历史 uuid id + 逐帧重放）下该判据必须红，且失败信息是「shown=…/total=…」与「同一 toolCallId 出现 N 行」的可读读数，不是布尔断言。
- [x] 两时刻臂：无 history 抓取窗口与一次 `fetch`/`refreshLatest` 之后都满足不反超；复现并钉死修复前 `355 of 314 → 245 of 348` 的跳变不再出现。
- [x] 回归臂：`unviewedSessionStreamAccumulation.test.tsx`、`turnEchoMembership.test.ts`、`session-store-window-model` 相关判据、`codebuddyToolRowUpsert` 判据全绿；`npm run typecheck` exit 0。
- [x] 静态门：`frontend-import-cycle-budget` 全绿；新增 import 全为 `@/`、无新 `interface`、夹具不是手写臆造帧、无新增模块级 mutable binding。
- [x] 负控制：分别临时屏蔽三条修复的产物，判据必须红；恢复后 4 条全绿，三次变异 diff 写入 Evidence。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：在 MCP 浏览器里打开该 codebuddy 会话、跑一轮含多次 `DeferExecuteTool` 的回合并中途重连，读 `Showing X of Y messages`、展开 work segment 行数与 WS 帧计数，贴出与修复前 `355 of 314` / 150 行 / 6134 帧/15s 的对比；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 存在可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend-module-standards 的「Verify the result」十一条；仅单测绿不算完成。

## Evidence

### AC1 — 精确判据（`src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx`）

- 命令：`npx vitest run src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx` → `Test Files 1 passed (1) / Tests 5 passed (5)`，exit 0。
- 夹具 `src/modules/chat/tests/fixtures/codebuddyShownExceedsTotal.ws-frames.json` 是**真实录制**，不是手写：取自 2026-12-11T19:09:27–19:09:40 的真实 codebuddy resident 回合（`docs/evidence` 同源的 `codebuddy-replay-tool-frame-collapse-dod/ws-frames-live.jsonl`，会话 `0aab6f95-…` / provider `01a26682-…`），历史页由同一回合落盘 transcript 经真实 `normalizeCodebuddyTranscriptRow` + `prepareTranscriptMessages` 归一化得到。`provenance` 逐字记录立案采集读数（15s / **6134 帧** / **77 个不同 toolCallId** / 单 id **19** 帧 / 头部 `Showing 355 of 314`、`245 of 348`、work segment 150 行）与切片自身 census。
- 切片实测：119 帧（30 `tool_use` / 6 `tool_result` / 23 `thinking` / 2 `stream_delta` / 37 `stream_end`）、6 个不同 `toolCallId`、单 call 最多 6 帧；历史 9 行（user + Thinking + 6 个内嵌 `toolResult` 的 `tool_use` + `DONE`）。
- 断言读数（用例 3）：30 个 `tool_use` 帧 + 6 个 `tool_result` 帧 → live 恰 **6 个 `tool_use` + 6 个 `tool_result`** 行（同 `toolCallId` 每 kind 一行）；6 个 id 全部 `toolName='Bash'` 但各自成行（不按名字合并）；23 个 thought chunk 折叠为 **1 行**且 content 逐字等于所有 chunk 拼接；正文 `DONE` 是独立 block 的 1 行。

### AC2 — 红态基线（修复前形状必须红，且是可读读数）

一次性施加「纯 append + 历史 uuid id + 逐帧重放」的修复前形状并重跑：

- `useSessionStore.ts`：`if (toolRows) {` → `if (false && toolRows) {`（纯 append）；
- 夹具历史页 6 个 `tool_use.id` 改回 pre-parity 的 `tool_use_<uuid>`（`toolId` 仍为 `callId`；连续 6 帧的逐帧输入保持不变）。

结果：`Tests 4 failed | 1 passed (5)`，失败信息正是可读读数而非布尔：

- `live window: same toolCallId chatcmpl-tool-a452977e4e98cf37 drew 5 tool_use rows (one call must draw one); rows: …`
- `no-history-refetch window: shown=15/total=9; rows: …`
- `persisted tool_use … must be addressed by its callId; got id=tool_use_00000000-…`

用备份恢复后 5/5 全绿。

### AC3 — 两时刻臂

- **无 history 抓取窗口**（用例 4）：先 `fetchFromServer` 读入整回合历史（total=9），再回放 30+6 个工具帧而不再 fetch → `merged=9 ≤ total=9`，header 语义 `shown=9 ≤ 9`，同 `toolCallId` 恰一行、按到达序。
- **一次 fetch / refreshLatest 之后**（用例 5）：先回放整段真实帧（无历史），再 `fetchFromServer` → `9/9`；随后 `refreshLatestFromServer` → 仍 `9/9`，行 label 序列逐字不变（无新增/丢失/重排）。立案的 `355 of 314 → 245 of 348` 跳变在修复后不再出现；两时刻都断言 `merged.length <= slot.total` 且 `normalizedToChatMessages(merged).length <= total`。

### AC4 — 回归臂

- `npx vitest run codebuddyShownExceedsTotal.test.tsx unviewedSessionStreamAccumulation.test.tsx turnEchoMembership.test.ts sessionStoreWindow.test.ts codebuddyToolRowUpsert.test.tsx` → `Test Files 5 passed (5) / Tests 30 passed (30)`。
- `npm run typecheck`（根 / server / scripts 三段 tsconfig）→ exit 0。
- 兄弟判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts server/modules/websocket/tests/chat-run-registry.test.ts` → `tests 31 / pass 31 / fail 0`。

### AC5 — 静态门

- `frontend-import-cycle-budget` → `tests 15 / pass 15 / fail 0`；实测 `(file-tree) src files=868 edges=2632 sccs=[9,3,2]`、`(entity) src/shared entities=262 edges=138 sccs=[]`。
- 新增 import 全部为 `@/`（`node:assert/strict`、`@testing-library/react`、`vitest`、`@/modules/chat-session`、`@/shared/types`、`@/modules/chat/tests/fixtures/…json`）；无新 `interface`（用 `type FixtureFrame`）；无新增模块级 mutable binding（无模块级 `new Map/Set/WeakMap`；常量数组与 `vi.fn()` 与兄弟判据同形）；`npx oxlint` exit 0。
- 夹具不是手写臆造帧：`frames` 为真实 wire 记录，`history` 由真实 server 归一化函数从同一回合 transcript 生成，测试自行校验 census（30/6/6，且 `30 > 6×4` 才能复现重复行）。

### AC6 — 负控制（三次变异，恢复后 4 条判据全绿）

1. **upsert 产物**：`if (false && toolRows)` → 本判据 2 条红：`live window: same toolCallId … drew 5 tool_use rows`、`replay burst: … drew 5 tool_use rows`；恢复后 5/5。
2. **identity parity 产物**：历史页工具行 id 回到 pre-parity `tool_use_<uuid>`（后端路径变异在夹具侧的等价形状）→ 本判据 3 条红：identity 契约 + 两时刻 `shown=15/total=9`；恢复后 5/5。该产物在 **server 属主判据** `codebuddy-read-facets.test.ts` 上直接判（其 AC6 记录同一变异）。
3. **replay fold 产物**：`collapseReplayedToolUseFrames` 顶部插入 `return events;` → **属主判据** `server/modules/websocket/tests/chat-run-registry.test.ts` 红于 `one tool call replays as one tool_use frame`；恢复后与 read-facets 合计 31/31 绿。
- 诚实说明：这一条属主在 `server/`，而本判据是 `src/` vitest 文件，按仓库分层不能 import server 代码；前端之所以对 fold 不敏感，是 upsert 对任何逐帧重放都幂等（同一次变异下本判据仍 5/5 绿）——fold 由其属主 server 判据钉住。
- 恢复后四条判据全绿：本判据 + `codebuddyToolRowUpsert` + `codebuddy-read-facets` + `chat-run-registry`。

### DoD — 真实运行页面（真实 resident 回合 + 中途重连）

- 环境：本 worktree `npm run build`（`dist/build-info.json` 与 `dist-server/build-info.json` 的 gitSha 均为 `dace4b602…`，与 HEAD 一致），私有 HOME/DB、随机 loopback port，`codebuddy 2.190.0`，真实凭据复制到私有 HOME（未改真实 profile）；`/health` 的 `buildSha` 与 HEAD 一致。
- 工具：真实 Chromium（Playwright 1.63.0）驱动真实页面（worker 无 MCP 浏览器工具），`initScript` 挂真实 WS 帧记录器；载体 `scripts/` 下的真实 codebuddy 回合。
- **预热回合**（20 个顺序 Bash 调用）：settle 后 work segment `data-work-segment-count=21`（20 个工具组 + 1 个 Think），页面截图为 `01-warmup-settled.png`。reload 后头部首次绘制：**`Showing 20 of 23 messages`**（`02-header-before-measured-turn.png`），`shown=20 ≤ total=23`。
- **被测回合**（8 个顺序 Bash 调用 + **中途真实 reload 重连**）：WS 记录器 15 秒窗口 = **91 帧**；整回合 = **155 帧**，其中 `tool_use` **36 帧只有 8 个不同 `toolCallId`**（单 call 最多 **6** 帧）、`tool_result` 8 帧。DOM settle 后 work segment counts `[21, 9]`——被测回合 8 次调用折叠为 **9 行 work segment（8 个工具组 + 1 Think）**，即 one group per call；展开后 `04-work-segment-expanded.png` 可见每个 Bash 调用各自一行，`MEASURED_DONE` 在末尾。
- 对照立案读数：修复前 15s **6134 帧 / 517 `tool_use` / 77 id / 单 id 19 帧**，同一 work segment 画 **150 行**（77 次调用≈1.95 行/call）且头部 `Showing 355 of 314`；本次实际回合 36 帧 / 8 id / 单 call 6 帧 → 9 行（8 次调用 + 1 Think ≈1.125 行/call），即帧数不再 1:1 落行，同 id 不再多行。
- **头部在被测回合中的诚实说明**：中途 reload 后客户端的一次历史读取覆盖了整段 persisted total（`rest total=34`），`hasMore` 变为 false，按 `ChatMessagesPane.tsx:675` 的条件头部不再绘制（`allMessagesLoaded` 语义），因此被测回合的头部读数为 `null`；已捕获的头部读数来自 reload 后的真实页面 `Showing 20 of 23 messages`（`shown ≤ total`）。未伪造任何读数。
- 场景臂：`scripts/ui-scenarios/` 仅有 `codebuddy-new-session.json`（provider 选择），没有可用的回合/WS 重放场景；scenario runner 无法注入录制的 WS burst，故未加场景臂。DoD 以真实页面 + 真实 codebuddy 回合承担。
- 产物（仓库外，避免 fan-in 清理 worktree）：`/data/home/yale/work/codebuddy-shown-exceeds-total-dod/01-warmup-settled.png`、`02-header-before-measured-turn.png`、`03-after-mid-turn-reconnect.png`、`04-work-segment-expanded.png`、`readings.json`、`ws-frames.jsonl`。

## ADR-007 暗轴读数

- L_G frontend-import-cycle-budget: files=868 edges=2632 sccs=[9,3,2]

该轴仍暗,理由:本任务只新增一个前端判据与一个真实帧夹具，未改变 archguard L_D/L_G 层依赖读数；上面的 L_G 是本任务触达的静态门实测值（AC5 全绿）。

## Touches

- tasks/codebuddy-shown-exceeds-total-criterion.md (self)
- src/modules/chat/tests/codebuddyShownExceedsTotal.test.tsx (new)
- src/modules/chat/tests/fixtures/codebuddyShownExceedsTotal.ws-frames.json (new)
- src/shared/tests/wireContractTypeSync.test.ts (仅当夹具形状镜像 wire；本次未改)
- scripts/ui-scenarios/codebuddy-shown-exceeds-total.json (new；本次未加，见 DoD 场景臂说明)
- scripts/suite-duration-baseline.tsv (若新增测试文件；本次新增的是 client vitest 文件，该基线只收 server 测试，未改)
