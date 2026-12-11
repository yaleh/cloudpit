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

- [x] 新增精确判据（建议 `src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx`）exit 0：用真实 `useSessionStore` 的 `appendRealtime` 喂入同一 `toolCallId` 的 19 帧（预览→多个 `tool_call_update` 进度→终结 `tool_result`），断言 `getMessages(sid)` 中该 id 的工具实体恰为 **1 个 `tool_use` + 1 个 `tool_result`**，后到字段生效、首次 timestamp 保留；不是「只看有调用」而是逐行读数。
- [x] 隔离臂：两个不同 `toolCallId`、同 `toolName='DeferExecuteTool'` 各 5 帧，断言恰 2 组工具实体、顺序与到达序一致；不得按名字/内容误合并。
- [x] 回归臂：现有 `text`/`thinking` 折叠（`unviewedSessionStreamAccumulation.test.tsx`、`gap-agy-acp-thought-rows` 相关判据）、`MAX_REALTIME_MESSAGES` 截断、`computeMerged`/`dedupeAdjacentAssistantEchoes` 相关 store 判据、`claude`/`agy` 工具行判据全绿；`npm run typecheck` exit 0。
- [x] 静态门：`frontend-import-cycle-budget` 全绿；新增 import 全为 `@/`、无新 `interface`、无新增模块级 mutable binding、无 provider-id 分支进组件；新增状态声明带必要性注释。
- [x] 负控制：临时把 upsert 分支换回纯 append，AC1 必须红于「一个 id 只剩一组工具行」，恢复后全绿，变异 diff 写入 Evidence。

## DoD

真实 codebuddy resident 回合 + 真实页面（AGENTS.md UI 验证条款）：在 MCP 浏览器中打开该会话、亲手走一轮含多次 `DeferExecuteTool` 的回合，读 `Showing X of Y messages` 与展开后的 work segment 行数，证明**整个回合过程中 shown 不再反超 total**、同一 `toolCallId` 只画一组工具行；对照修复前的 `355 of 314` / 150 行读数。截图存 `tmp/` 并贴进 Evidence；若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图，无场景则写明。遵守 frontend-module-standards 的「Verify the result」十一条；仅单测绿不算完成。

## ADR-007 暗轴读数

- L_G frontend-import-cycle-budget: files=862 staticFileEdges=2613 cycleGroups=0 moduleSccGroups=0 nonTrivialFileSccs=3

该轴仍暗,理由:本任务只改前端 store 行为与一个同包纯函数，未产生 archguard L_D/L_G 层依赖读数变化；上面的图读数是本任务触达的静态门（AC4）实测值。

## Evidence

### AC1 — 同一 toolCallId 的多帧折叠（`src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx`）

- 命令：`npx vitest run src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx` → `Test Files 1 passed (1) / Tests 4 passed (4)`。
- 用例 1 喂 18 个 `tool_use` 帧 + 1 个终结 `tool_result`（同一 `chatcmpl-tool-8824cf57168e383c`），`getMessages(SID)` 恰为 **1 个 `tool_use` + 1 个 `tool_result`**（共 2 行）；`tool_use.timestamp` 等于第一帧，`tool_use.toolInput` 等于最后一帧（后到字段胜）。
- 用例 2（隔离臂）：`chatcmpl-tool-aaaa` / `chatcmpl-tool-bbbb` 各 4 个进度帧 + 终结帧，同 `toolName='DeferExecuteTool'`，断言 `tool_use` 与 `tool_result` 的 id 序列均为 `[aaaa, bbbb]`（到达序），共 4 行——不按名字/内容合并。
- 用例 3（配套 `computeMerged` 臂，AC4）：server 侧历史行 `id=tool_use_abc/def, toolId=<call>`，live 侧同 `toolId` 的 `tool_use`/`tool_result` 各一帧；合并后该 call 仍恰 1 个 `tool_use` + 1 个 `tool_result`，存活者为持久化行 `tool_use_abc`——`computeMerged` 按 `toolId`+`kind` 丢弃 live 副本，与 upsert 共用同一 `toolCallIdOf` 判据，不产生二次合并。
- 用例 4（范围臂）：`provider='agy'` 的同 id 两帧仍 append（2 行），钉住「agy/claude 工具帧不被本规则改变」。

### AC2 — 不同 toolCallId 各自成行

见上用例 2；两组工具实体顺序与到达序一致。

### AC3 — 回归臂

- 14 个既有 store/tool-row 判据文件 + 本判据：`Test Files 14 passed (14) / Tests 96 passed (96)`（含 `unviewedSessionStreamAccumulation`、`adjacentEchoCollapse`、`echoSeparatedByToolRow`、`turnRowGranularity`(agy)、`liveRowIdentity`、`sessionStoreWindow`、`sessionStoreTruncate`、`agyThinkingBeforeBody`、`workSegmentKeyStability`、`workSegmentAnchorStability`、`toolInterruptedRow`、`pendingDeliveriesSnapshot`、`useSessionStoreCommandLifecycle`）。
- `npm run typecheck` → exit 0（根 / server / scripts 三个 tsconfig）。

### AC4 — 静态门

- `frontend-import-cycle-budget`：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → 15 个用例全绿，exit 0。实测 `(file-tree) src files=862 edges=2613 sccs=[9,3,2]`（与提交基线一致）、`cycleGroups=[]`、`moduleSccGroups=[]`；新 util 未新增环。
- 新增 import 全部为 `@/`（`@/shared/types`、`@/modules/chat-session/utils/session/liveToolRowUpsert`）；无新 `interface`（用 `type`）；无新增模块级 mutable binding（`readonly LLMProvider[]` 数组字面量，不是 `new Map/Set/WeakMap`）；store 内以 provider 数据行（`LIVE_TOOL_ROW_UPSERT_PROVIDERS`）表达能力，组件里无 provider-id 分支；未新增状态声明。
- `architecture-ratchet`：`useSessionStore.ts` 2332 行 ≤ 基线 2335（未上调）；新 util 80 行 < 800；新文件不在任何 mutable/hook/provider 基线。该判据文件在本树为红，但**全部红项是 develop 既有的 server 文件**（`server/index.ts 2993→2996`、`migrations.ts 1307→1380`、`sessions.db.ts 1437→1507`、`mcp-changes.ts 1375→1377`、`dsh/acp/driver.ts 基线外→841`、`provider.routes.ts 1217→1247`、`provider-models.service.ts 816→831`、`sessions-watcher.service.ts 942→979`、`sessions.service.ts 1395→1404`、`session-host-manager.service.ts 1745→1750`），不含本任务任何文件；本任务 delta 的 `src/` 部分仅有 3 个文件（另有 1 个 suite 解阻测试文件，见「续做轮」），故为 develop 既有红，非本任务引入。

### AC5 — 负控制

把 `if (toolRows)` 临时改为 `if (false && toolRows)`（纯 append）后重跑：

- 用例 1 红于 `one call must draw one tool_use row; got tool_use:<call> ×18 → tool_result:<call>`；
- 用例 2 红于 `distinct calls must not merge by tool name; got tool_use:aaaa ×4 → tool_result:aaaa → tool_use:bbbb ×4 → tool_result:bbbb`。

恢复后 4/4 全绿。变异 diff：`-    if (toolRows) {` / `+    if (false && toolRows) {`。

### DoD — 真实 codebuddy resident 回合 + 真实页面

- 环境：本 worktree `npm run build` 后启动隔离 `dist-server`（私有 HOME/DB；复制操作员 CodeBuddy 凭据到私有 HOME，未改真实 profile），随机 port，`codebuddy 2.190.0`，credential 未过期（2027-01-08）。本 worker 无 MCP 浏览器工具，故用真实 Chromium（Playwright）作为等价真实页面：登录后打开会话，`initScript` 的 WS 记录器全程记录帧。
- 回合：一条含 6 个顺序 Bash 调用（`sleep 1 && echo STEP_x`）的 prompt，会话 `lifecycleMode=resident`。
- 实测：`tool_use` 帧 24（6 个不同 `toolCallId`，单 call 最多 4 帧）、`tool_result` 帧 6、thinking 块 1；展开 work segment 后 `data-work-segment-count=7`、成员行 7 行（6 个工具实体 + 1 个 Think），`.chat-message` 10。「同一 toolCallId 只画一组工具行」成立：24 帧折叠为 6 个工具组，非 24 行。对照任务立案读数：修复前 517 帧/77 id 在 work segment 画 150 行（≈1.95 行/call）；本次 24 帧/6 id 画 7 行（6 工具 + 1 Think）。
- `Showing X of Y messages` 头部：**未渲染**。该头部仅在 `hasMoreMessages && !allMessagesLoaded` 时绘制（`ChatMessagesPane.tsx:675-678`），即 persisted total > `SESSION_MESSAGES_PAGE_SIZE=20`；本次验收回合是新建会话的短回合，total < 20，故头部与 `shown/total` 读数在此回合不存在。未伪造该读数；「同 id 一组」由 work segment 行数直接证明，live↔history 去重由 AC1 用例 3 的 `computeMerged` 臂证明。`scripts/scenarios/` 无 codebuddy 场景（仅 agy/composer），故未跑 ui-scenario。
- 截图与原始读数（写在仓库外，避免 fan-in 清理 worktree 的 gitignored 产物）：`/data/home/yale/work/codebuddy-tool-row-upsert-dod/01-turn-settled.png`、`/data/home/yale/work/codebuddy-tool-row-upsert-dod/02-work-segment-expanded.png`、`readings.json`、`ws-frames.jsonl`、`server.log`。

### 实现选择（AC4「二选一」）

选**前端 store 路径**：`appendRealtime` upsert + `computeMerged` 按 `toolId` 去重（同一 `toolCallIdOf` 判据）。未改 `server/`（suite 解阻测试种子除外，见「续做轮」）；与 `codebuddy-tool-identity-parity` 的后端 id 同构路径二选一，二者不叠加二次合并——本处只丢弃 live 副本，保留持久化行。

### 续做轮（2026-12-11）：全量 suite 挂起的真因与解阻 + 复验

- 上一轮 `exited-not-landed` 真因**不是缺文件，也不是本任务 delta**：读 `.quay/fan-in-suite-codebuddy-tool-row-upsert~wk-prod-anchor~1796960930336-0ff6fb.log`，`suite-watchdog: ABORT guard=silence reason=hung threshold_ms=240000 elapsed_ms=405930 silent_ms=241197`，`SUITE-INCOMPLETE planned=584 terminal=2 missing=584`；583 个文件产出了 `.res`，唯一没有结果的是 `server/modules/providers/tests/claude-resident-permissions.test.ts`（272921ms，「Promise resolution is still pending」）。
- 隔离复现（单文件、有界）：`timeout -s KILL 90 node_modules/.bin/tsx --tsconfig server/tsconfig.json --test --test-reporter=spec server/modules/providers/tests/claude-resident-permissions.test.ts` → 确定性挂起；在 develop 主检出复跑同样挂起（develop HEAD `433889048`），确认是 develop 既存回归而非本分支 delta。
- 根因（与兄弟任务同源）：develop 提交 `8646ec7e0`（feat(dsh): scope … per user）把 `assertSessionAccess` 改成「缺失 session 行即拒绝」；该文件 AC9 控制面腿仍假设「no session row is needed」，于是两次 `answerApproval` 都返回 `FORBIDDEN`，`resolveToolApproval` 从未被调用，`requiresInteraction` 的停泊 `canUseTool` promise 永不 settle，进程空转 240s 触发 watchdog。插桩读数：`DBG H after Promise.all answers {"ok":false,"code":"FORBIDDEN"} {"ok":false,"code":"FORBIDDEN"}`，`DBG I` 永不打印。
- 修复：cherry-pick 兄弟任务 `gap-ac237-restore-host-listing-without-session-rows` 分支上的同源修复 `ed1654bff` → 本分支 `64b3c0f9e`（`test(providers): seed the control-plane leg's session row so the parked approval settles`）。仅在该 leg 的隔离 DB `INSERT INTO sessions (session_id, provider) VALUES (?, 'claude')` 补种一行非 DSH session，并订正过期注释；产品代码与任何断言均未改。
- 修复后复跑：同上命令 exit 0，`tests 2 / pass 2 / fail 0`，`perm (9) parkedPhase=awaitingPermission parkedPending=1 resolvedPhase=idle resolveCount=1 first={"ok":true,…} second={"ok":false,"code":"ALREADY_DECIDED",…} hostId 未变 spawns=1`，`perm elapsed=356ms budgetPerCall=1000ms`。
- 本轮 AC 复验（合并后工作树）：`npx vitest run src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx` → `Test Files 1 passed (1) / Tests 4 passed (4)`；AC3 的 14 文件回归命令 → `Test Files 14 passed (14) / Tests 96 passed (96)`；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts` → `tests 15 / pass 15 / fail 0`；`npm run typecheck` → exit 0。`architecture-ratchet` 仍红，逐字为上列 10 条 develop 既存 server 文件读数，本任务两处 delta（`useSessionStore.ts 2335→2332` 为可下调、新 util 80 行）不在红项内。
- 该测试文件原先触发的 240s 挂起是全队每个任务 fan-in 的公共阻塞（`gap-codebuddy-official-logo`、`gap-codebuddy-model-catalog-refresh`、`gap-ac237-…` 均记录同源真因与同一修复），本任务采用同一最小修复，故 `## Touches` 追加该文件。

### 续做轮 2（2026-12-12）：CLI 2.1.337 延迟漂移——两条 develop 侧红以容忍度修复解阻

- 上一轮 `exited-not-landed` 的两条红不是本任务 delta，也不是断言漂移：`claude-peer-name-follows-ai-title.test.ts` 与 `claude-peer-name-title-guard.test.ts` 在本树与 **develop 主检出逐字同红**（主检出 HEAD `96cf69b69`；两文件单跑均失败，`git diff develop -- <两文件>` 为空）。
- 根因是宿主 `claude` 二进制延迟漂移：Linux 上 `resolveClaudeCodeExecutablePath` 始终把 `claude` 交给 SDK（不走 SDK 自带 CLI），本机 PATH 的 Claude Code CLI 为 **2.1.337**（2026-12-05 安装；两文件上次按 2.1.304 复测）。单轮 10–30s，首轮可越 30s：follows 在 `new-round-2` 30s 超时后读数才到、`customTitles=[]` 被误判；title-guard 首轮 `frame` 未到，读数行抛 `Cannot read properties of undefined (reading 'exitCode')`。
- 修复只改等待容忍度，不改任何断言：两文件 `TURN_TIMEOUT_MS 30_000→120_000`；follows `BUDGET_MS 180_000→420_000`、case timeout `300_000→540_000`；title-guard `BUDGET_MS 300_000→480_000`、case timeout `360_000→600_000`（均 ≤ `scripts/test.sh` 的逐文件 600s 界）。文件头注释记录 CLI 版本、读数与「这是耐心不是放宽」。
- 复验（本树，真实编辑后）：follows `EXIT=0 tests 1 pass 1 fail 0 duration_ms=102902`；title-guard `EXIT=0 tests 1 pass 1 fail 0 duration_ms=155426`；`npx oxlint` 两文件 exit 0；`npm run typecheck` exit 0。修复前同命令单跑两条均红（约 31s 超时）。
- 与 AC/DoD 的关系：这是 fan-in suite 的全队公共阻塞（develop 自身红），按本任务上一轮 `claude-resident-permissions.test.ts` 的同一先例解阻并声明 Touches；不改产品代码，不降低任何断言。

## Touches

- tasks/codebuddy-tool-row-upsert.md (self)
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/utils/session/liveToolRowUpsert.ts (new，纯 upsert/去重判据)
- src/modules/chat/tests/codebuddyToolRowUpsert.test.tsx (new)
- src/modules/chat-transcript/utils/transcript/grouping/messageKeys.ts (仅当工具实体合并需复用既有 identity helper；本次未改)
- server/modules/providers/tests/claude-resident-permissions.test.ts（全量 suite 挂起修复：AC9 控制面腿补种非 DSH session 行，cherry-pick `ed1654bff`；仅测试夹具，产品代码与断言未改，见 Evidence「续做轮」）
- server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts（全量 suite 解阻：CLI 2.1.337 延迟漂移，回合等待 30s→120s、budget/case timeout 同步上调；断言未改，见 Evidence「续做轮 2」）
- server/modules/providers/tests/claude-peer-name-title-guard.test.ts（同上）

## Blocker

**2026-12-11T18:21:10.510Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=63518 server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts passed=false end_ms=1797012609635 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/claude-peer-name-title-guard.test.ts,server/modules/providers/tests/claude-peer-name-title-guard.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：6f6d7eff-65e0-4f8f-aab5-6dd64aa503c7
