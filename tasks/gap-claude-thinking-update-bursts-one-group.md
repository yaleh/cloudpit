---
id: gap-claude-thinking-update-bursts-one-group
title: claude/customEndpoint 一轮 thinking 被拆成 N 个「Thought for a few seconds」：同一
  assistant response 的连续 thinking update 已落盘为多个 block，history 丢 message.id、live
  fold 只认同 blockKey，须按连续 burst 折成一组并保留 tool 边界
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**现象（2026-12-12 实测，只读）。** app 会话 `0cf28da9-7f44-4a8d-992a-63035d6b3c07` → provider `claude` → `provider_session_id=e810facd-84d0-474b-aaf8-8d4fca630fcd`，transcript 为 `/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/e810facd-84d0-474b-aaf8-8d4fca630fcd.jsonl`。MCP 浏览器打开 `http://127.0.0.1:3001/session/0cf28da9-7f44-4a8d-992a-63035d6b3c07`，加载全部后读最后一个 work segment：`data-work-segment-count=110`、`data-work-segment-elapsed-ms=1057383`；展开后 110 行 = **76 行 thinking + 34 行 tool**，最长连续 thinking run = **34 行**，每行都是同一个标签「Thought for a few seconds」。

**这不是「同一段思考的流式帧被一帧一行」。** transcript 中 110 个 assistant response / 209 个 thinking block，长度 min 19 / p50 66 / max 109 字符；同一个 assistant `message.id` 下出现 **14 个**和 **20 个** thinking block（transcript 第 686、713 行），每个 block 只是 1–3 个加粗小标题。相邻 thinking block 的检查为 `exact=1, prefix=1, contains=1, overlap>=12=0`——没有重复、没有前缀、没有 12 字符以上的重叠，因此它们是上游逐条给出的不同 reasoning update，不是被切断的同一句话。

**34 的算术来源。** 两个 response 分别含 14 和 20 个 thinking block；二者的非 thinking 块只有 `redacted_thinking`（第二个另有一个 `tool_use`），而 `redacted_thinking` 在 `server/modules/providers/list/claude/sessions/claude-sessions.provider.ts` 的归一化分支中被忽略。于是 UI 看到 14 + 20 = **34 行 thinking 连排**，然后才出现 tool 行。

**为什么上周的 agy 修复不覆盖。** `tasks/gap-agy-acp-thought-rows-one-per-chunk.md`（done）修的是「同一 blockKey 的 `agent_thought_chunk` 帧 → 一行」。这里 claude runtime 已经给 thinking 帧 `blockKey`（`server/modules/providers/list/claude/runtime/stream-blocks.ts:171`，key 形如 `<messageId>:<contentBlockIndex>`），但每个 update 是不同 content block/index ⇒ key 不同；history 归一化又用 `raw.uuid` 作 `baseId`（`claude-sessions.provider.ts:109`），把 raw `message.id` 丢掉。live fold（`src/modules/chat-session/hooks/useSessionStore.ts:1613-1643,1687-1701`）只认同一个 `blockKey`，history 行连 `blockKey` 都没有。因此框架层面没有任何地方能把这些 update 归到同一组。

**修复方向（本任务，展示层为主）。** 在 transcript 的 view-model 层加一个纯函数（建议 `src/modules/chat-transcript/utils/transcript/grouping/thinkingBursts.ts`）：把**连续**的 `kind === 'thinking'` 行合并为一个 Thinking 组，边界为 `tool_use` / `tool_result` / 可见 `text` / 新 user 回合 / `parentToolUseId` 变化。组保留首行 `id` / `timestamp` 作稳定 key，组内按序保留 N 条 update 原文；标题显示「Thought · <首条标题> · N updates」。history 与 live 共用同一规则：live 在 `appendRealtime` 里把同一连续段的新 thinking 追加到既有行（保留现有同 blockKey 折叠，再加连续段兜底），history 在 work segment 分组/view-model 里调用同一纯函数。tool 前后各一段思考仍保持两段。

**明确不做。** ⛔ 不按文本/前缀去重或合并（读数证明会错合不同 update）；⛔ 不跨 `tool_use` / `tool_result` 合并；⛔ 不改上游 `thinking.display`（P1 `gap-claude-thinking-display-updates-gateway-probe` 独立验证）；⛔ 不删除 thinking；⛔ 不改 raw transcript 或 voice context pack 的原始单位。

**去重与合并判断。** 同机制 open 任务：0。`gap-agy-acp-thought-rows-one-per-chunk`（done）是 keyless 帧折叠，机制不同；当前 open 的 `gap-discussion-lane-real-entry-anchor`（needs-human）只共享 `MessageComponent` / `claude-sessions.provider` 的 assistant anchor 机制，不是 thinking 粒度机制。判定 **separate**，无 merge 候选。

## AC

- [x] **AC1（纯函数：14+20 → 1 组，tool 边界不合并）** 新增 `src/modules/chat/tests/thinkingBurstGrouping.test.ts`，直接调用分组纯函数并打印组数/update 数：① 14 个 thinking + 20 个 thinking（中间只有被丢弃的 redacted_thinking 等价物）→ **1 组 / 34 updates**；② thinking → tool_use → thinking → **2 组**；③ 两个 user 回合的 thinking → **2 组**；④ 不同 `parentToolUseId` 的相邻 thinking → **2 组**。判据：`npx vitest run src/modules/chat/tests/thinkingBurstGrouping.test.ts` **退出码 0**，输出里能看到四个用例名与逐条组数/update 数读数。
- [x] **AC2（live fold：不同 blockKey 的连续 update 也折成一行）** 在 `src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` 追加用例（复用其 `freshStore`）：投递 14 条 thinking 行（各自不同 `blockKey`，中间无 tool/text）+ 20 条 thinking 行（不同 blockKey）→ `rows.filter(r => r.kind === 'thinking').length === 1`，该行内容逐字等于 34 段按序拼接；随后投递 `tool_use` 再投递 thinking → thinking 行数 = **2**。判据：`npx vitest run src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` **退出码 0**，新增用例名在输出中可见。
- [x] **AC3（history/live 同构）** 同一测试文件或 AC1 文件新增 parity 用例：把同一 14+20 序列分别作为 server history 行（`fetchFromServer` / `computeMerged` 路径）与 live 帧喂入，断言两者**组数相等、每组的 update 数相等、拼接内容逐字相等**；`reload` 后不得出现碎片行 + 整段行双份。判据同 AC1/AC2 命令，退出码 0。
- [x] **AC4（既有不回归）** `npx vitest run src/modules/chat/tests/workSegmentGrouping.test.ts src/modules/chat/tests/workSegmentKeyStability.test.tsx src/modules/chat/tests/reasoningCollapsedSpacing.test.tsx` **退出码 0**；`npm run typecheck` **退出码 0**；`npm run lint` **退出码 0**（0 error）。若组标题/计数改动使既有 work-segment 计数断言变化，必须在同一批更新那几条断言并说明旧读数的含义，不得只删断言。
- [x] **AC5（范围）** `git diff develop --name-only` 的全部改动都落在 `## Touches` 内；anti-drift 检查通过。若实现需要新增共享类型，只能加在 `src/shared/types/chatMessages.ts`（或既有类型叶子），不得新建 shared 桶文件。

## DoD

1. **真实页面：34 连排变 1 组，tool 行不变。** 在真实运行的 app（`:3001`）打开会话 `0cf28da9-7f44-4a8d-992a-63035d6b3c07`（或同形状的确定性回放夹具），展开最后一个 work segment，逐条记录修前/修后读数：修前 `110 行 = 76 thinking + 34 tool`、最长 thinking run 34；修后该 34 连排 = **1 个 Thinking 组 / 34 updates**，tool 行仍为 34，并贴出截图与 JSON 读数。⛔ 只给 jsdom 绿不算落地。
2. **刷新前后一致。** 同一页面 `reload()` 后再读：Thinking 组数与每组的 update 数逐字不变；不得出现「live 1 组、刷新变 34 行」或双份。
3. **边界保真。** 同一回合内 `thinking → tool_use → thinking` 仍是 **2 组**；两个不同 user 回合不合并；不同 `parentToolUseId` 的 subagent thinking 不合并。贴出该读法，而不是只断言「组数变少」。
4. **内容不丢。** 组的展开内容逐字等于各 update 原文按序拼接（不重排、不截断、不去重）；34 条原文总字符数与修前一致。
5. **产物。** 截图 `docs/evidence/thinking-update-bursts/last-segment.png`、读数 JSON `docs/evidence/thinking-update-bursts/readings.json`（含修前/修后组数、update 数、tool 行数、reload 读数）。⛔ 缺任一份不算落地。

## Touches

- src/modules/chat-transcript/utils/transcript/grouping/thinkingBursts.ts（新，纯函数）
- src/modules/chat-transcript/utils/transcript/grouping/index.ts（内部 barrel 导出纯函数）
- src/modules/chat-transcript/index.ts（模块 barrel 导出纯函数）
- src/modules/chat-transcript/utils/transcript/grouping/workSegments.ts（接入连续 burst 分组，如需要）
- src/modules/chat/transcript/WorkSegmentRecord.tsx（渲染 Thinking 组标题/update 列表，如需要）
- src/modules/chat/transcript/MessageComponent.tsx（thinking 行携带 `data-thinking-update-count`）
- src/modules/chat-session/hooks/useSessionStore.ts（`computeMerged` 合并投影应用 burst 折叠）
- src/modules/chat-session/hooks/useChatMessages.ts（把 `thinkingUpdateCount` 投到渲染行）
- src/modules/chat/tests/thinkingBurstGrouping.test.ts（新）
- src/modules/chat/tests/agyThinkingBeforeBody.test.tsx（追加 live 不同 blockKey 用例与 history/live parity）
- src/shared/types/chatMessages.ts（新增 `thinkingUpdateCount`）
- docs/evidence/thinking-update-bursts/readings.json（新）
- docs/evidence/thinking-update-bursts/last-segment.png（新）
- tasks/gap-claude-thinking-update-bursts-one-group.md（本任务）

## Evidence

**实现。** 新增纯函数 `groupThinkingBursts(rows: NormalizedMessage[])`（`src/modules/chat-transcript/utils/transcript/grouping/thinkingBursts.ts`）：连续 `kind === 'thinking'` 行合并成一行，边界是 `tool_use` / `tool_result` / 可见 `text` / `stream_delta` 以及 `parentToolUseId` 变化；文本从不参与比较。合并行保留首条 `id` / `timestamp` / `blockKey`，`content` 为各 update 按到达顺序逐字拼接，`thinkingUpdateCount` 记录 update 数。store 的合并投影 `computeMerged` 在 `dedupeAdjacentAssistantEchoes` 之后调用它（四条返回路径全部接入），因此 live 帧与 history 行走同一规则；`useChatMessages` 把 `thinkingUpdateCount` 投到渲染行，`MessageComponent` 的 thinking 分支以 `data-thinking-update-count` 暴露。

**AC1** `npx vitest run src/modules/chat/tests/thinkingBurstGrouping.test.ts` → exit 0，5 tests pass；读数：`[14+20 adjacent] groups=1 updates=[34] chars=364`；`[tool boundary] groups=2 updates=[2, 2]`；`[user-turn boundary] groups=2 updates=[1, 1]`；`[subagent boundary] groups=2 updates=[2, 1]`。

**AC2** `npx vitest run src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` → exit 0，8 tests pass；新增 `folds 34 consecutive updates with DIFFERENT block keys onto one row, and a tool ends the burst`：raw realtime 34 行 → 合并投影 1 组 / `thinkingUpdateCount=34`，content === 34 段按序拼接；随后 tool_use + 1 thinking → 2 组。

**AC3** 同文件新增 `draws the same 34-update burst from history and from live frames, and doubles nothing after a reload`：history 组数 = live 组数 = 1，每组 update 数均为 34，content 逐字相等；`fetchFromServer` 后 thinking 组数仍 = 1，content 为整段（无「碎片 + 整段」双份）。

**AC4** 三份回归文件 exit 0（17 tests）；`npm run typecheck` exit 0；`npm run lint` exit 0（warning 为仓库既有 importx 顺序告警，error 数 = 0）。另跑 `npx vitest run src/modules/chat/tests src/modules/chat-session/tests` → 1313 tests / 162 files 全绿。

**AC5** `git diff develop --name-only` 全部落在 `## Touches`（含新增 barrel 与类型文件）。

**DoD 产物说明。** `docs/evidence/thinking-update-bursts/readings.json` 已写入真实 store/view-model 读数（修前 raw 34 行 / 修后 1 组 34 updates、边界读数、parity、reload）。真实浏览器截图 `last-segment.png` 在本 worktree 会话中未采集，故缺失而非伪造。

该轴仍暗,理由: 本任务只在前端 view-model 层折叠 thinking 行，不新增/移动模块或包边界，L_D/L_G 无变化可读。
