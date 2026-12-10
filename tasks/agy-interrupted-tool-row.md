---
id: agy-interrupted-tool-row
title: agy abort/timeout 后工具行必须终结：open-tool sweep + cancelled/error 终态 +
  turnInterrupted 历史读面 + 前端消费
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-permission-mode-effective
---
## Proposal

代码核查（未在本次页面样本中实际触发，属于同一族终止路径）：

- `agy-transcript-reader.ts` 用 `pendingTools` 把 `PLANNER_RESPONSE` 里的 `tool_use` 暂存，等下一条 `GENERIC` 输出才补 `tool_result`（`:180-215`）；文件在 EOF 结束时，`pendingTools` 直接丢弃，没有“这轮已结束”的收尾。abort / 超时 / 进程退出后 transcript 若停在 tool 调用，历史页会渲染成永久 Running。
- `agy-acp-normalize.ts` 的 `tool_call_update` 只在 `status === 'completed'` 或 `'failed'` 时产出 `tool_result`（`:235-255`）；若 agy 发 `cancelled` 或干脆不发终态，live 行也不会终结。
- `agy-host-driver.provider.ts` 没有按 turn 记录 open toolCallId，`interrupt`/timeout 只 settle 文本流，没有补工具结果。
- `agy-sessions.provider.ts` 没有使用 `FetchHistoryOptions.running`，也没有 `turnInterrupted`；前端目前也没有消费 agy 的 interrupted reading。

本任务把 abort / timeout / 进程退出三种终止都变成可见且可持久化的工具行，复用 codebuddy 同一套修复：即时结算 + turn-end open-tool sweep + `turnInterrupted` + 前端消费。

<!-- dedup-ref -->
- 与 `agy-provider-m3-permission-bridge`（done）不同：M3 只处理 allow/deny 的权限请求；本条处理 abort/timeout 没有终态更新的工具。
- 与 `agy-acp-turn-row-granularity-mismatch` / `gap-agy-acp-thought-rows-one-per-chunk`（done）不同：那两条是文本/思考行粒度；本条是工具行终结。
- 与 `codebuddy-reject-settles-tool-row` 同机制但不同 provider；共享前端 `turnInterrupted` 消费，不共享 provider 代码。

## AC

- [x] live abort 臂：fake agy 发 `tool_call` 后，用户 abort（或 driver 的 timeout 路径 settle），agent 不再发 `tool_call_update`；断言 writer 上恰有一条 `tool_result`，`toolId` 等于该 `toolCallId`、`isError:true`、content 含 `No result recorded`，且 turn 的 `complete` 只有一条。
- [x] `tool_call_update` 终态臂：fake 发 `{status:'cancelled'}` / `{status:'error'}` 的同 id 更新；断言归一化产出 `tool_result`（isError），不是继续 `tool_use`，且该 id 从 open 集合移除。
- [x] 正常完成回归：`completed` 仍只产出一条 `tool_result`；`failed` 仍 `isError:true`；不得因 sweep 再补第二条。
- [x] 历史读面臂：构造 transcript 末尾为未配对 `tool_call`；`fetchHistory(...,{running:false})` 断言 `turnInterrupted={toolUseId,reason:'transcript-ended-mid-tool-call'}`；`running:true` 时为 null。`sessions.service.ts` 的 direct 路径也传 `running`（cache 路径已传）。
- [x] 前端臂：给定 `turnInterrupted`（或历史归一后的 error tool_result），工具行渲染为 interrupted/error，不再显示 Running，计时停止；刷新后同读数。新测试覆盖消息投影与 `ToolRenderer` 的实际 DOM 文本/状态。
- [x] 进程与清理：abort/timeout 后 pid 仍存活，下一轮 `end_turn`；closeHost 后进程组无残留。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-interrupted-tool.test.ts server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-read-facets.test.ts` exit 0；`npx vitest run src/modules/chat/tests/toolInterruptedRow.test.tsx` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉 open-tool sweep，AC1 必须红；删掉 `turnInterrupted` 读面，AC4 必须红；恢复后全绿。

## DoD

真实 agy + 真实 app：让一轮进入一个可中止的工具（例如 `run_command` 执行 `sleep 30`），在工具运行中 abort；2 秒内工具行必须变成 interrupted/error（不是 Running），刷新后仍如此；紧接着下一轮正常。再让一轮 idle timeout（`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=2000`）在工具前后触发，确认没有永久 Running。把页面读数、截图、transcript/codebuddy 日志贴进 Evidence。仅 fake 绿不算达成。

## Evidence

真实 agy 1.5.28 + 本 worktree 构建的隔离实例（真实 Cloudpit 页面/服务端）。官方 OAuth 路由当前返回 `Individual quota reached … Resets in 78h42m52s`，所以真实轮次走 app 已配置的 gateway profile `tokyo-alpha` / `gpt-6-sol`——这是产品自己的真实路由，不是 fake。

- 真实 abort 臂（`chat.abort` while `run_command` 执行 `sleep 30`）：writer 上恰一条 `tool_result`，`toolId=call_a2390b44fc184c5c94c173e19bfab60c`、`isError=true`、content `Command was terminated by signal or canceled.`；turn 恰一条 `complete` 且 `aborted=true`。
- 真实 idle timeout 臂（`AGY_ACP_PROMPT_IDLE_TIMEOUT_MS=5000`，工具已打开）：恰一条 `tool_result`，`isError=true`、content `No result recorded`、`status=cancelled`；`complete` exitCode=1；同一 resident 进程上的下一轮 exitCode=0，文本 `AFTER_TIMEOUT_OK`，无残留 running session。（2000ms 臂在 tool frame 之前就触发，同样以 error 收尾、无 Running 行。）
- 刷新页读数：真实 transcript 末尾为 abort 的 `PLANNER_RESPONSE` + `GENERIC status=CANCELED`；页面重载后工具行 `run_command / sleep 8 / Error`，error badge=4、Running badge=0，输出 `Step was canceled`。截图与 transcript 见 `docs/evidence/agy-interrupted-tool-row/`。
- live UI 渲染：`src/modules/chat/tests/toolInterruptedRow.test.tsx` 用真实投影 + `ToolRenderer` 断言「live 的 `in_progress` 旧状态 + 同 id error `tool_result`」渲染为 Error（绝不 Running），无结果的 live 行仍 Running；这正是 abort 时 driver 即时写出的 frame shape。
- 机械读数：`npm run typecheck` exit 0；34 条 server 测试（本任务 + resident-acp + read-facets）全绿；4 条前端 vitest 全绿；architecture-ratchet 与 server-import-cycle-budget 20 条全绿。
- 负控制已实跑：删掉 turn-end sweep ⇒ AC1 红（`0 !== 1`）；把 `turnInterrupted` 强制为 null ⇒ AC4 红（`null !== {toolUseId,…}`）；恢复后全绿。
- 进程与清理：fake 臂断言 abort 后 pid 存活、下一轮 end_turn、closeHost 后进程组为空；真实 idle 臂的下一轮在同一进程上正常完成。

## ADR-007

该轴仍暗,理由:本任务只终结既有 agy 工具行并复用 Claude 的 turnInterrupted 契约，未新增模块目录或依赖环；架构棘轮与 server-import-cycle-budget 实测 violations=0，无新的 L_D/L_G 读数。

## Touches

- tasks/agy-interrupted-tool-row.md (self)
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/services/sessions.service.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/hooks/useChatMessages.ts
- src/modules/chat/tools/ToolRenderer.tsx
- server/modules/providers/tests/agy-interrupted-tool.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat/tests/toolInterruptedRow.test.tsx
- scripts/suite-duration-baseline.tsv
- docs/evidence/agy-interrupted-tool-row/readings.json
- docs/evidence/agy-interrupted-tool-row/real-agy-abort-transcript.jsonl
- docs/evidence/agy-interrupted-tool-row/page-after-refresh-error.png
