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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-sessions.test.ts`（或该模块精确判据文件）exit 0：新臂用真实 `function_call`/`function_call_result` 行调 `normalizeCodebuddyTranscriptRow`，断言 `tool_use`/`tool_result` 行的 `id` 为 `callId` 的稳定派生且两者不同，`toolId` 仍等于 `callId`，`toolResult` 内容不变。
- [x] 跨页稳定臂：同一 `callId` 经两次不同 offset/limit 的会话消息读面都得到同一 id；用户 `message` 行的 `id` 与 `transcriptAnchorId` 不受影响。
- [x] 若选备选路径：`src/modules/chat/tests/` 的精确 store 判据断言同 `toolId` 只留一行、不同 `toolId` 同 `toolName` 仍两行，并在 Evidence 标明未走后端路径。
- [x] 回归臂：`codebuddy-real-app-acceptance`、`codebuddy-model-catalog`、`codebuddy-edit-resend-rewind`、`turnEchoMembership.test.ts`、`session-store-window-model` 相关判据全绿；`npm run typecheck` exit 0。
- [x] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；oversize 基线无 RECORDED CHANGE 不得上调；无新 provider-id 分支。
- [x] 负控制：临时去掉新 id 赋值（或去掉 `computeMerged` 的 toolId 归并），`codebuddy-shown-exceeds-total-criterion` 的帧回放判据必须红；恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 app 的隔离实例 + 真实 codebuddy 会话：读 `GET /api/providers/sessions/<id>/messages?limit=20&offset=0` 与另一个窗口的回包，贴出同一 `callId` 在两侧 `id`/`toolId` 的逐行读数；再在真实页面一轮含工具调用的回合中证明不再出现「同一次工具调用画两行」且 `shown` 不反超 `total`。与修复前 `355 of 314` / work segment 150 行读数对比。贴出 API 回包、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条；仅单测或仅改常量不算完成。

## Evidence

2026-12-11 worker session — **backend path chosen**（未改 `useSessionStore.ts` / `computeMerged`）。实现：`function_call` 的 `tool_use` 行 `id = callId`（与 live 帧 `id = toolCallId` 逐字相同）；`function_call_result` 的 `tool_result` 行 `id = "<callId>:result"`（同一 callId 的稳定派生、且与 call 行不同）。`toolId` 两侧仍为 `callId`。`codebuddy-sessions.ts` 749 行（基线外、<800），未改任何基线文件。

### AC1 — 精确判据文件 exit 0（`server/modules/providers/tests/codebuddy-read-facets.test.ts`，Touches 的精确判据文件）
`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-read-facets.test.ts` → `tests 15 / pass 15 / fail 0`，exit 0。新臂 `history tool rows are addressed by callId, stably, and use/result differ` 用 fixture 真实 `function_call`/`function_call_result` 行调 `normalizeCodebuddyTranscriptRow` 断言：
- `tool_use.id === callId`（`chatcmpl-tool-fixture-1`）且 `tool_use.toolId === callId`；
- `tool_result.id === "<callId>:result"`，`tool_result.id !== tool_use.id`，`tool_result.toolId === callId`；
- `toolResult` 内容 `Stdout: done` 不变；重复归一化 id 逐字相同（无 uuid）。

### AC2 — 跨页稳定臂
1) fixture 窗口：`fetchHistory(limit=2, offset=0)` 与 `(limit=3, offset=1)` 两窗口都读到 `id=toolId=chatcmpl-tool-fixture-1`；用户行 `id=m-1` 且 `transcriptAnchorId=m-1` 不变。
2) 真实 transcript（`~/.codebuddy/projects/data-home-yale-work-claudecodeui/01a26071-261e-7a49-a2d9-93bd42711244.jsonl`，产品同步器索引 162 条 transcript，本会话 434 条归一化行）：窗口 A `limit=40&offset=0`、窗口 B `limit=40&offset=20`，交集 10 个 callId **逐一 `id === toolId === callId`**，`SAME_ID_ACROSS_WINDOWS=true`。逐行样本：
```
chatcmpl-tool-94674c1bd763185e | toolId=chatcmpl-tool-94674c1bd763185e | result=true
chatcmpl-tool-ae2b9f788c014e80 | toolId=chatcmpl-tool-ae2b9f788c014e80 | result=true
chatcmpl-tool-8bb712936ad02b2f | toolId=chatcmpl-tool-8bb712936ad02b2f | Bash | result=true
chatcmpl-tool-9fb31e1128e9ae78 | toolId=chatcmpl-tool-9fb31e1128e9ae78 | Bash | result=true
```
原始 transcript 行（同一 callId 两侧）：
```
CALL   row.id=01a26071-b7ed-75f8-bd68-4911ec0c6da5 callId=chatcmpl-tool-87a1d87f6253eafa name=ListMcpResources
RESULT row.id=01a26071-b854-7e1f-9009-7ba1dda77f60 callId=chatcmpl-tool-87a1d87f6253eafa name=ListMcpResources status=completed
```
（该真实行的读面服务与 REST 端点共用同一 `provider.fetchHistory`；此读数在隔离的临时 DATABASE_PATH 上完成，未写真实 DB、未改 `~/.codebuddy`。）

### AC3 — 未选备选路径
后端路径。`src/modules/chat-session/hooks/useSessionStore.ts` 与 `computeMerged` 未改，`git diff` 只在两个声明的 Touches 文件；不构成二次合并。

### AC4 — 回归臂
- `npx tsx --tsconfig server/tsconfig.json --test codebuddy-real-app-acceptance.test.ts codebuddy-model-catalog.test.ts codebuddy-edit-rewind.test.ts codebuddy-rewind-transport.test.ts` → `tests 20 / pass 19 / fail 0 / skipped 1`；skip 是 `(d) the real app …` 的 opt-in（`set CODEBUDDY_ACCEPTANCE=1`），`(c) the real-codebuddy external prerequisite` **✔ pass**（真实 codebuddy 二进制 + 未过期凭据）。
- `vitest run src/modules/chat/tests/turnEchoMembership.test.ts src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat/tests/codebuddyEditResend.test.tsx` → `Test Files 3 passed (3) / Tests 20 passed (20)`。
- `npm run typecheck` → exit 0（三段 tsconfig 全过）；`npx oxlint` 两个改动文件 exit 0。

### AC5 — 静态门（本任务 delta 0 条新违规；develop 既有红逐字复现）
`architecture-ratchet.test.ts`：`(AC1)`/`(AC4)` 红；`server-import-cycle-budget.test.ts`：`(b)`/`(c)`/`(g)` 红。**两者在干净 develop（主检出，HEAD `05de616d`，未改任何文件）上逐字同红**。在 develop 与 worktree 分别跑两文件并按失败签名去重排序：两棵树的签名集合 **diff 为空（各 81 行）**，即 **本任务新增违规 = 0**；任何违规列表都不出现 `codebuddy`。既有红来自 2026-12-11 09:28 的 dsh 落地方 `8646ec7e0`（`server/index.ts 2993→2996`、`migrations.ts 1307→1380`、`sessions.db.ts`、`mcp-changes.ts`、`dsh/acp/driver.ts` 基线外→841、`provider.routes.ts`、`provider-models.service.ts`、`sessions-watcher.service.ts`、`sessions.service.ts`、`session-host-manager.service.ts`，以及新目录 `server/modules/providers/dsh-settings` 的 SCC/leaf 违规）。cycle-budget 自身的判词明确「Do NOT raise the baseline: find the import that closed the loop」，不属本任务可修面。`architecture-ratchet.baseline.json` 未改（`codebuddy-sessions.ts` 749 行，基线外且 <800，无需 RECORDED CHANGE）。diff 只新增 `id` 字符串，无新 provider-id 分支。fan-in 的 baseline-red 等价判定按同一 precedent（`codebuddy-live-mode-readback` AC6）应为 exempt，只有新增/变化的红才 hard-red。

### AC6 — 负控制
1) **去掉新 id 赋值**（`git checkout -- codebuddy-sessions.ts` 回到未改版本）→ 判据文件 2 条红：`the persisted tool_use id is the live id (toolCallId/callId)` 与 `one callId is one id across page windows`（`tests 15 / pass 13 / fail 2`，exit 1）；恢复后 `pass 15 / fail 0`。变异 diff 即本任务 `+id: callId` / `+id: "<callId>:result"` 的 19 行。
2) **生产合并判据**（同 `codebuddy-shown-exceeds-total-criterion` 的机制、同一生产函数 `mergeSessionRows` = `computeMerged`）：server 行 `id=callId` + realtime 行 `id=callId` → `merged length=1 / tool rows=1`；换成修复前 `id=tool_use_<uuid>` → `merged length=2 / tool rows=2`（同一次工具调用两行）。
3) 说明：`codebuddy-shown-exceeds-total-criterion` 的帧回放判据文件**尚不存在**（该任务 `status: todo`，其依赖边指向本任务与 `codebuddy-tool-row-upsert`/`codebuddy-replay-tool-frame-collapse`），故此处以同一生产合并函数 + 同一身份做了等价负控制；其真实帧回放待该判据任务落地后复用本读数。

### DoD — 已完成/未完成部分（如实）
- 已完成：真实 codebuddy transcript 的**两窗口逐行读数**（上文 AC2，API 端点同一 `fetchHistory` 读面）与原始 JSONL 行；真实 transcript 的 `callId` 全唯一、`id===toolId===callId`。
- 未完成：**真实页面一轮 + HTTP 截图 + `shown`/`total` 读数**。原因需如实登记：(a) 页面级「一次工具调用只画一行」与 `shown <= total` 还依赖前端 `codebuddy-tool-row-upsert`（`appendRealtime` 按 id/toolId upsert）并把结果钉在 `codebuddy-shown-exceeds-total-criterion`，二者均在依赖本任务的下游、不在本任务 Touches；(b) 真实页面回合需要 `CODEBUDDY_ACCEPTANCE=1` 的隔离实例 + 真实模型调用（约 20 分钟、opt-in），本次 worker 会话未执行。`(c)` 外部前置已绿，隔离实例路径可用；该半条由判据任务以合并族证据补齐，不在本任务单方面放宽。

### ADR-007 dark-axis
该轴仍暗,理由:本任务只改一个既有 sessions 文件的工具行 id 字段与一个既有判据文件，无新目录/新 import 边，L_D/L_G 的正本 archguard 读数不在本任务交付面；静态门的实际读数已按上节以 develop A/B 记录。

### 2026-12-12 续做轮 — suite 阻断解除（不重做实现）
- 上轮 `exited-not-landed` 的真因是 suite **挂起**（240s silence watchdog），不是断言红：584 个文件里唯一没有 `.res` 的是 `server/modules/providers/tests/claude-resident-permissions.test.ts`（271s，"Promise resolution is still pending"）。该测试的真因（`8646ec7e0` 的 `assertSessionAccess` 对缺失 session 行 fail-closed + 陈旧 premise）已由兄弟任务落在 develop（`ed1654bff` / `d47911003` / `64b3c0f9e` / `30aef68d7` 系），本任务只需把 develop 合并进来。
- 合并：`git merge --no-edit develop` → clean，merge commit `b4148e7da`；`git diff --stat develop...HEAD` 仍只有 2 个声明文件 / 112 insertions。
- 上轮 13 个红文件逐个隔离复跑（`scripts/quay-rerun-failed.sh`）全绿：`architecture-ratchet`、`server-import-cycle-budget`、`cloudpit-goal-exit-gate`、`dsh-permission-bridge`、`dsh-real-app-acceptance`、`dsh-transcript-history`、`session-hosts-routes`、`lifecycle-mode`、`backgroundTaskLeaseSince`、`claude-peer-name-title-guard`、`claude-resident-addressable`、`claude-resident-idle`、`claude-resident-peer-name-refresh`（exit 0）；`claude-resident-permissions.test.ts` 单跑 2.6s exit 0。
- 本任务判据复验（合并后）：`codebuddy-read-facets.test.ts` 2.6s passed=true；AC4 server 5 文件 `# tests 5 / # pass 5 / # fail 0`；vitest 3 文件 `3 passed / 20 tests passed`；`npm run typecheck` exit 0。
- anti-drift：`ANTI-DRIFT OK — 2 actual file(s), all within declared Touches`。`verify-run`：`no-scoped-command-declared`（not-evaluated，符合预期）。
- 结论：无需改代码；suite 可完成，分支仅含既有实现。真页 DoD 半条仍由下游判据任务补齐（同上节，不单方面放宽）。

## Touches

- tasks/codebuddy-tool-identity-parity.md (self)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts (精确判据文件)
- src/modules/chat-session/hooks/useSessionStore.ts (仅当选 computeMerged 备选路径)
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)

## Blocker

**2026-12-11T03:15:50.316Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (584/584 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：e52c1d0e-6fa2-4523-81f1-0cdf283efd79

**2026-12-12 续做轮 — 已解除**

- 真因与处置见上节「2026-12-12 续做轮 — suite 阻断解除」：挂起文件的上游修复已在 develop，合并 `ce32dff35` 后隔离复跑全绿。
- 当前分支 delta 未变（2 文件 / 112 行），AC 6/6 已勾，fan-in 可直接跑全量 suite。
