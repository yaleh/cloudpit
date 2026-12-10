---
id: codebuddy-reject-settles-tool-row
title: codebuddy 拒绝/中断后工具行必须终结（即时 denied result + turn-end open-tool sweep +
  turnInterrupted）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-resident-apply-selection
---
## Proposal

现场读数：会话 `cb4cc44a-3600-4719-b042-419b3ab5536f` 的 transcript 有 29 条 `function_call` / 28 条 `function_call_result`；最后一条 Bash `chatcmpl-tool-ae832a4a06d28e52` 没有 result。用户在 23:01:36 reject，CodeBuddy 23:01:39 以 `stopReason: cancelled` 收尾，CLI 日志写 `SDK requested interrupt, permission denials: 0`；页面侧栏已 idle，但 Bash 行仍显示 Running，计时到 469.6s。截图：`tmp/codebuddy-review/codebuddy-session-stuck-tool-row.png`。

机制：`createCodebuddyTurnOutcomeMessages()` 只在 `outcome === 'PERMISSION_DENIED'` 时生成 denied `tool_result`（`server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts:355-374`）；这次真实 reject 被 CodeBuddy 归为 interrupt/CANCELLED，于是没有行。`lastRejectFor()` 又是 session 级（`server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts:267-279`），不区分 turn。`fetchHistory` 忽略 `options.running`（`server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts`），Claude 已有 `readInterruptedTurn`（`server/modules/providers/list/claude/claude-sessions.provider.ts:1134-1160`）可复用；`server/modules/providers/services/sessions.service.ts:817-822` 的 direct 路径还漏传 `running`（cache 路径 `:790-801` 已传）。

本任务把“拒绝 / 中断 / 进程死”三种终止都变成可见且可持久化的工具行，不允许再出现永久 Running。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m3-permission-bridge`（done）不同：M3 建三选项映射与无人值守拒绝；本条负责拒绝之后的行终结、turn 归属与历史读面。
- 与 `codebuddy-provider-m2-resident-acp`（done）不同：M2 的 cancel 只保证进程存活与下一轮可用；本条保证 UI 行与历史行一致。
- 与 Claude 的 `readInterruptedTurn` 同机制但不同 provider；本条复用其契约，不改 Claude 行为。

## AC

- [x] fake ACP reject 臂：fake 发 `session/request_permission`，客户端 decision `{allow:false}`；prompt 结果故意是 `stopReason:'cancelled'` 且 `_meta.outcome:'CANCELLED'`（不是 PERMISSION_DENIED）。断言 writer 上恰有一条 `tool_result`，`toolId` 等于请求的 `toolCallId`、`isError:true`、content 含 `Permission denied`；turn 结束不再补第二条；`allPending()=0`。
- [x] `tool_call_update` 终态臂：fake 发 `{status:'cancelled'}` / `{status:'error'}` 的同 id 更新；断言归一化产出 `tool_result`（isError）而不是继续 `tool_use`，且该 id 从 open 集合移除。
- [x] turn-end 扫尾臂：fake 发一个 `tool_call` 后直接回 `end_turn`，不发 result；断言 driver 在该轮 `complete` 前补一条 `tool_result`，`isError:true`，content 含 `No result recorded`，且只有一条。
- [x] 历史读面臂：构造 transcript 末尾为未配对 `function_call`；`fetchHistory(...,{running:false})` 断言 `turnInterrupted={toolUseId,reason:'transcript-ended-mid-tool-call'}`；`running:true` 时为 null。`sessions.service.ts` 的 direct 路径也传 `running`（cache 路径已传）。
- [x] 前端臂：给定 `turnInterrupted`，工具行渲染为 interrupted/error，不再显示 Running；计时器停止；刷新后同读数。新测试文件断言消息投影与 `ToolRenderer` 的实际 DOM 文本/状态。
- [x] turn 归属臂：turn 1 发生一次 reject；turn 2 正常结束且无拒绝；断言 turn 2 不产生 denied `tool_result`，turn 1 的 id 不被复用/错配。把 session 级 `lastRejectFor()` 作为唯一来源的实现会让该臂红。
- [x] `npm run typecheck` exit 0；`codebuddy-permission-bridge` / `codebuddy-resident-acp` / `codebuddy-read-facets` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉即时 denied 或 turn-end 扫尾，AC1/AC3 必须红；恢复后全绿。

## DoD

真实 app + 真实 codebuddy：在 `default` 模式发一条会触发 Bash 的 prompt，点 Deny；2 秒内该工具行必须变成 denied（不是 Running），turn 结束，计时停止；刷新页面后仍显示 denied/interrupted，而不是 Running。再发一轮，用 abort 取消正在运行的工具，断言该行同样被终结，进程仍存活可接下一轮。把页面读数、截图、transcript/codebuddy 日志贴进 Evidence。仅 fake 绿不算达成。

## Evidence

### Fake / 判据读数

- `server/modules/providers/tests/codebuddy-reject-settlement.test.ts`：5/5。覆盖 (a) CANCELLED reject 即时行、(b) 终态 update（cancelled/canceled/error/failed）+ open 集合移除 + tool_call 进度 status 不入行、(c) turn-end 扫尾、(d) turn 归属、(e) 历史 `turnInterrupted`（尾部 + 中段未配对调用，`running:true` 时为 null）。
- `src/modules/chat/tests/toolInterruptedRow.test.tsx`：合并 develop 后 10/10（sibling `agy-interrupted-tool-row` 的 4 臂 + 本任务的 6 臂）。本任务臂：投影 → DOM（Error 徽标、无 Running）、控制臂（无 marker）仍 Running、live denied 行（wire 路径）Error、`isSegmentRunning=false`（计时停止）、刷新同读数；sibling 臂：in_progress + sweep result 必须 Error、completed 不得变 Error。
- 兄弟判据：`codebuddy-permission-bridge` 9/9、`codebuddy-resident-acp` 6/6、`codebuddy-read-facets` 13/13、`codebuddy-contract` 27/27、`codebuddy-frontend` 5/5、`codebuddy-commands-facet` 3/3、`agy-interrupted-tool` 5/5、`architecture-ratchet` 6/6、`server-import-cycle-budget` 14/14、`frontend-import-cycle-budget` 15/15。
- 负控制（本会话实跑后已复原）：禁用即时 denied ⇒ (a) 红（content 不含 `Permission denied`）；禁用 turn-end 扫尾 ⇒ (c) 红（`exactly one row for the one open call`）；复原后 5/5 绿。
- `npm run typecheck`（tsconfig + server/tsconfig + scripts/tsconfig）exit 0。
- 架构棘轮：合并后 `codebuddy-host-driver.ts` 799 行（≤800）；`sessions.service.ts` 1392（基线 1395）；`useSessionStore.ts` 2316（基线 2335）；`useChatSessionState.ts` 1336（基线 2127）；`architecture-ratchet` 6/6。
- 合并 develop 时与 sibling `agy-interrupted-tool-row` 的三处冲突已解：`sessions.service.ts` 采用其一行的 `providerSessionId, running,`；`ToolRenderer.tsx` 保留其 “error result 先于陈旧 lifecycle” 排序并加上 `interrupted` 终态词；`toolInterruptedRow.test.tsx` 取两套用例并集。

### Suite 红修复（2026-12-11 continuation 轮）

- 上一轮 exited-not-landed 的 suite 红（`added=lint,src/modules/chat/tests/{activityIndicatorResponsive,adjacentEchoCollapse,authoritativeTokenReadingChannels,replayCursorAcrossRuns,transcriptScrollOwnership}.test.tsx`）已定位并修复，非环境问题：
  - `npm run lint` 退 1 的真因是新增 `toolInterruptedRow.test.tsx` 以深路径跨模块 import（`boundaries/dependencies` 三条 error：`@/modules/chat-session/hooks/useChatMessages`、`@/modules/chat-session/utils/session/turnInterruptedRows`、`@/modules/chat-transcript/utils/transcript/grouping/workSegmentTitle`）。改为经 `@/modules/chat-session` / `@/modules/chat-transcript` barrel 导入，并在两个 barrel 补 `TurnInterruptedReading` / `INTERRUPTED_TOOL_RESULT_CONTENT` / `applyTurnInterruptedToTranscript` / `isSegmentRunning` 的 re-export。
  - 5 个 sibling 测试的 partial `SessionStore` mock 缺 `getTurnInterrupted`，`useChatSessionState` 的新调用抛 `TypeError: sessionStore.getTurnInterrupted is not a function`；已在每个 mock 补 `getTurnInterrupted: vi.fn(() => null)`。
- 复跑读数：6 个 chat 测试文件 71/71；provider 判据（reject-settlement + permission-bridge + resident-acp + read-facets + contract + frontend + commands-facet + agy-interrupted-tool）73/73；`architecture-ratchet` + `server-import-cycle-budget` + `frontend-import-cycle-budget` 35/35；`npm run typecheck` exit 0；`npm run lint` exit 0。

### 真实 app + 真实 codebuddy（DoD，`CODEBUDDY_ACCEPTANCE=1`，隔离实例，真实模型，headless Chromium）

- 最终读数在合并 develop 并重建后的树上取得：`codebuddy-real-app-acceptance.test.ts` (a)(b)(c)(d) 4/4 ✔，`ok:true`，`worktreeHead = 3a8c12a2cbcab5dcfe704d1dd95e720b0c00cbe2 = health.buildSha`。
- Deny：点 Deny 后工作段 `data-work-segment-running` 翻 false，`denyRowSettledInMs = 25`（≤2000）；展开后 Bash 行 `data-card-folded-status=\"error\"`，文本含 `Permission denied for tool: Bash`。
- 刷新：`page.reload` 后 reject 行的段 `data-work-segment-running=\"false\"`，展开可见 `Turn interrupted before this tool returned a result.`（`rejectRowAfterRefresh`）。
- Abort：真实 `sleep 20` 工具运行中按 Stop；`abortRowSettledInMs = 103`（≤2000），行 `data-card-folded-status=\"error\"`，卡片文本 `$ / sleep 20 / Error / Run the requested sleep command / cancelled`；随后同一进程接受下一轮并渲染 `AFTER_ABORT_*`（`abortNextTurnVisible:true`）。
- Transcript 读数（agent 自己的 jsonl）：reject 的 Bash `chatcmpl-tool-8b12a264877765c9` 只有 `function_call`、**没有** `function_call_result`，且其后仍有后续 turn 行 ⇒ 只查尾部会丢这颗行，历史读数必须扫全篇未配对调用；abort 的 `chatcmpl-tool-ab9d30cf8f385232` 有 `function_call_result status:\"incomplete\"`。
- 截图（`tmp/codebuddy-real-app-acceptance/screenshots/`）：`run-1796924107191-02-allow-round.png`、`-03-reject-round.png`、`-04-session-load-round.png`、`-05b-reject-row-after-refresh.png`、`-05-settings-after-refresh.png`、`-06-abort-row.png`。隔离实例 HOME 的凭据只复制不修改，真实 `~/.codebuddy` 未被触碰。

### ADR-007 暗轴

- L_G server-import-cycles: cycles=0（`server-import-cycle-budget.test.ts` 14/14；未新建 package 目录，`codebuddy/acp`、`host`、`sessions` 边保持单向）
- 该轴仍暗,理由:本任务只改 provider 的拒绝/中断结算与历史读面，不新增领域数据能力（L_D 无新读数）

## Touches

- tasks/codebuddy-reject-settles-tool-row.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/services/sessions.service.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/codebuddy-reject-settlement.test.ts (new)
- server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat-session/hooks/useChatSessionState.ts
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/sessionHistoryPage.ts (new)
- src/modules/chat-session/utils/session/turnInterruptedRows.ts (new)
- src/modules/chat-session/index.ts (barrel re-export)
- src/modules/chat-transcript/index.ts (barrel re-export)
- src/modules/chat/tools/ToolRenderer.tsx
- src/modules/chat/tests/toolInterruptedRow.test.tsx (new)
- src/modules/chat/tests/activityIndicatorResponsive.test.tsx (mock 补齐)
- src/modules/chat/tests/adjacentEchoCollapse.test.tsx (mock 补齐)
- src/modules/chat/tests/authoritativeTokenReadingChannels.test.tsx (mock 补齐)
- src/modules/chat/tests/replayCursorAcrossRuns.test.tsx (mock 补齐)
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx (mock 补齐)
- scripts/suite-duration-baseline.tsv

## Blocker

2026-12-10 的 exited-not-landed suite 红已解除：lint 退 1 的真因是新测试文件的跨模块深路径 import（`boundaries/dependencies`），5 个 sibling 测试的 partial `SessionStore` mock 缺 `getTurnInterrupted`。修复与复跑读数见 Evidence「Suite 红修复（2026-12-11 continuation 轮）」。
