---
id: gap-agy-acp-turn-row-granularity-mismatch
title: agy 同一段正文在 Think 前后各出现一次：live 一回合一行（累计 2841
  字符、首块时刻）与历史一步一行（丢工具步正文）粒度不同构，须按 tool_call 切段 + 历史先出正文行
status: done
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-acp-thought-rows-one-per-chunk
---
## Proposal

**症状（用户 2026-12-09 在增量输出窗口实测）。** 一个回合里，助手正文在 `Think` 段**前后各出现一次**：`Think` 之前那份从「任务已经写入存储盘，并通过 `task_get` 核查完毕。」开始，`Think` 之后那份起点完全相同。同一段文字，一个回合，两份。

**三十秒自证（判据，比截图更硬）。** 重复只存在于**增量输出的那个标签页**里——它是客户端 `realtimeMessages` 里的一条 live 行，磁盘上没有两份：

- 同一个标签页**不刷新** ⇒ 正文两份，中间夹 `Think` 段；
- **刷新页面**（或换标签页打开同一会话）⇒ `realtimeMessages` 清空，只剩历史 ⇒ 正文**一份**。

「不刷新两份、刷新后一份」成立，即证明本缺陷是**客户端呈现层的重复**，不是存储层写了两遍。

**根因：live 的分段粒度与历史的分段粒度不是同一件事。** 用生产 reducer 回放真实回合（会话 `fa7c8f24-31e8-400f-9bce-2619a73e63f6` 第 2942–3015 步）得到：

```
live segments (ONE live row accumulates all of them):
   step 2987 @02:41:39 len=77    "已确认候选 ID 空闲：`quay task view` 返回 `n…"
   step 2991 @02:42:32 len=23    "任务对象已创建，ID 未被占用。现在写入正文。"
   step 3015 @02:43:57 len=2741  "任务已经写入存储盘，并通过 `task_get` 核查完毕。…"
live row total len: 2841 | history prose rows: 1

rows holding the answer body: 2
   live:s:1            ts=02:41:39  exact=false  len=2841
   agy-assistant-3015  ts=02:43:57  exact=true   len=2741

merged order: live@18 -> 各步 thinking@28..30 -> agy-assistant-3015@29
```

四个机制，缺一不可：

**(a) agy 每「回合」只发一个 `blockKey`，一回合却有很多步。** `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:581` 的 `const blockKey = `agy-${appSessionId}-${++this.turnSerial}`;` 按回合递增，不是按块递增。于是本回合所有 `agent_message_chunk`（含中间叙述）都落在同一个 key 上，`updateStreaming`（`src/modules/chat-session/hooks/useSessionStore.ts:1766`）按 key 找行**全部累加进同一行**：2841 = 77 + 23 + 2741。

**(b) 历史侧是「一步一行」，而且丢掉做过工具调用的那一步的正文。** `server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts:114-131`：`const toolCalls = readToolCalls(record); if (toolCalls.length > 0) { …只 push tool_use… return normalized; }`，正文行（同文件 `:132-141`）在工具分支之后才 push，因此在「有 content 也有 tool_calls」的步上**永不产出**。本会话实测：`content + tool_calls` 的步 **84** 个（正文被历史丢弃）、只有 `content` 的步 **9** 个（保留）、只有 `tool_calls` 的步 **1362** 个。所以该回合历史只出 **1** 行正文（2741 字符），live 是 **1 行 2841 字符**。

**(c) 两边逐字永远不相等 ⇒ 现有去重规则一次都命中不了。** `dedupeAdjacentAssistantEchoes` 的 `sameReply`（`useSessionStore.ts:422-425`）是 trim 后**逐字相等**。2841 ≠ 2741，前提结构性不成立。

**(d) live 行的时间戳是回合第一块，所以它排在 Think 之前。** `updateStreaming` 的 `timestamp: existing?.timestamp ?? timestamp`（`useSessionStore.ts:1793`）保留首次 flush 的时刻 02:41:39；服务端正文行是 02:43:57，**差 2 分 18 秒**。`computeMerged` 按时间排序 ⇒ live 行（内含最终正文）落在 thinking 行**之前**，历史正文行落在其**之后** ⇒ 正文一份在前、一份在后。

**(e) 为什么它不会自愈。** `pruneRealtimeSupersededByServer`（`useSessionStore.ts:520`）对 live 行硬编码「永不退休」，并注释押注「回声会被 `dedupeAdjacentAssistantEchoes` 折叠」。押注被 (b) 判死，于是该行在整个标签页生命周期内留在 `realtimeMessages` 里。

**不是 `ce6f8ee9f` 引入的（已跑反例臂）。** 把 thinking 行**全部去掉**再回放同一回合（即 `ce6f8ee9f` 之前的历史形状），`rows containing BODY: 2` 依旧成立。该提交只把两份之间的间隔从「一条叙述行」换成「一串 Think 行」，让重复肉眼可见；它改的是 thinking 侧，正文侧一字未动。`ce6f8ee9f` 仍是 `agy-transcript-normalize.ts` 的唯一提交（`git log --oneline -1 -- <该文件>`）。

**为什么是常态而不是长尾。** 本会话 19 个用户回合，每回合「有正文的步」数为 `4,1,0,6,5,6,5,9,8,6,10,3,3,8,6,6,3,4,0` —— **16 个回合 ≥ 2 步**。即绝大多数回合的 live 行都是多步拼接的超串。

**生产环境就是修复前行为（逐机制 `git diff 787d1c36e..HEAD` 核对，不是假定）。** 线上 `dist-server/build-info.json` 为 `787d1c36e`。逐条读数：(i) `agy-host-driver.provider.ts` 自该构建有 +14/−8，但 `blockKey` 的**生成行**不在改动范围内（`blockKey` 在 diff 里只作为 `stillThisTurn` 的比较出现），机制 (a) 原样；(ii) `agy-transcript-normalize.ts` 在该构建之后**零提交**（`git diff --stat` 空），机制 (b) 原样；(iii) `useSessionStore.ts` 有新增（即前置任务的思考折叠），但 `sameReply`、`timestamp: existing?.timestamp ?? timestamp`、`isLiveRowId` 的「永不退休」三条**一行未动**（逐行 grep 零命中），机制 (c)(d)(e) 原样。另外 `depends_on` 那条前置任务已 `done`（11:12–11:25 落地），本条写作时它**已落地**——所以上面对比的是「前置任务落地后、本条未落地」的真实生产形状。

**选定方案 A（人的裁定，2026-12-09）：「叙述保留」，两头都改。**

1. **driver 侧：段边界 = 工具帧。** `tool_call` / `tool_call_update` 到达时关掉当前段——对当前 key 发 `stream_end`、`++segmentSerial`、新 key 为 `agy-{session}-{turn}-{segment}`。段边界是 driver 自己能观测的事实，不需要 agy 提供 block id。
2. **history 侧：先出正文行，再出工具行。** 改写 `agy-transcript-normalize.ts:114` 那个「有 tool_calls 就 return」的分支，使带 `content` 的步**先** push `agy-assistant-{step}` 再 push `tool_use` 行。

做完这两条，live 与历史**行对行同构**，`blockKey` 的 join 直接生效，不再依赖任何文本相等判断。第三条不变式必须保住：**思考永不占用正文块的 key**（`agy-acp-normalize.ts:114-131` 与 `agy-acp-thinking-block.test.ts` 钉住的回归防线）。

**叙述必须保留（这是本条的验收之一，不是可选项）。** 现状是 step 2987 的 77 字符、2991 的 23 字符「只在流式时可见、刷新后消失」——这是被本条重复症状盖住的第二个缺陷。方案 A 顺手修掉它：这两段成了独立的历史正文行。任何「让 live 行整体退休」的收敛都必须以「刷新后这两段仍在」为红线，否则等于把「叙述丢失」固化成设计。

**明确不做（防范围蔓延）。**

- ⛔ 不把 `dedupeAdjacentAssistantEchoes` 放宽成包含/前缀关系。已被既有 AC 明令禁止：包含关系会吃掉「先说结论再展开」的半个回复。若要放宽，必须同时给出「两个回合文本相同仍画两块」的反例。
- ⛔ 不改 `Reasoning.tsx` 的标签文案、不给 thinking 行补 `duration`——那是 `gap-agy-acp-thought-rows-one-per-chunk` 的范围。
- ⛔ 不改 `workSegments.ts` 的合并规则。
- ⛔ 不为换绿删断言、加 retries、把判据降级成 grep 某个字符串。
- ⛔ AC 不得使用裸 `bash scripts/test.sh`（用单文件命令收窄）。

<!-- dedup-ref -->
**去重与合并判断。** 同机制检索（按机制而非症状词）：`tasks/` 下无任何 open 任务以「live 行粒度 vs 历史行粒度不同构」为机制立案。相关但机制不同：[[gap-agy-acp-thought-rows-one-per-chunk]]（ready，思考帧一帧一行、归约成一行的**思考**侧）、[[gap-agy-acp-turn-step-budget]]（done，同一事实按 step 预算量）、[[gap-chat-stream-block-join-by-key]]（done，建立了「按 key 一块一实体」，本条正是该隐含假设「一个 key = 一块」被 agy 的回合级 key 打破）、[[gap-chat-dedupe-missing-text-to-stream-delta-adjacency]]（done，补 `(text→stream_delta)` 邻接，仍以逐字相等为前提）。合并判断：**separate**。理由：接受面独立（本条要的是「刷新前后有序序列逐字相同」，思考行数不是它的判据）；且前置任务已 `ready`、即将派发，改写它会丢掉已完成的 AC 与证据。落地顺序由 `depends_on` 表达：前置 `gap-agy-acp-thought-rows-one-per-chunk` 先落（它给出「一回合一行 + 一个 key」的样板与本条要沿用的段落判据表达），本条随后。

## Plan

1. **服务端归一化（history）**：`agy-transcript-normalize.ts` 把正文行提到工具分支之前，使 `content + tool_calls` 的步产出「`agy-assistant-{step}` 然后 `tool_use…`」的有序行，`normalizeMessage` 单行路径与文件读取路径保持同一词汇、同一顺序（`agy-transcript-thinking.test.ts` 的第 3 条读数已钉住这个同构要求）。
2. **驱动分段（live）**：`agy-host-driver.provider.ts` 在 `tool_call` / `tool_call_update` 帧到达时关闭当前段（对当前 key 发 `stream_end`、分配新段 key），回合结束仍只发一次终态 `stream_end`；`blockKey` 格式带 turn 与 segment 两级。**思考帧带自己的 key**：`agy-acp-normalize.ts` 的 `agyThoughtBlockKey()` 返回 `` `${blockKey}#thought` ``（`THOUGHT_BLOCK_KEY_SUFFIX`），与正文 key 命名空间天然不相交，`agy-acp-thinking-block.test.ts` 钉住这条。因此切段时**思考 key 随段 key 一起变**（`{segmentKey}#thought`），与 `breaksThoughtSegment()` 把 `tool_use`/`tool_result` 当思考段边界的既有规则同构。
3. **store 侧核对**：`updateStreaming` / `finalizeStreaming` / `computeMerged` 不新增按文本比较的分支——分段由 key 承担。若 `finalizeStreaming` 的「按 key 找 `stream_delta` 行」在段切换后找错行，只允许修「找哪一行」，不允许引入包含比较。
4. **测试**：服务端两处（归一化顺序、驱动帧序列），前端一处（live 三行 vs 历史三行的有序序列逐字相同 + 零 thinking 行同断言）。
5. **真实页面**：隔离实例跑一个「说 → 调工具 → 说」的假 ACP 回合，读数 live / 刷新两次的行序列，截图落 `tmp/`，并跑场景报告。

## AC

- [x] **AC1（history：带工具调用的步不再吞正文）** 改写 `server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts`：`PLANNER_RESPONSE` 同时带 `content` 与 `tool_calls` 时，产出行序为「thinking（若有）→ `agy-assistant-{step}` 正文 → `tool_use…`」。在 `server/modules/providers/tests/agy-transcript-thinking.test.ts` 追加用例：一个 `content + tool_calls` 的 step ⇒ 行数 = 1 + 内容行数 + 工具数，且 `rows[?].id === 'agy-assistant-<step>'` 出现在第一个 `tool_use` 之前。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-thinking.test.ts` **退出码 0**；该文件内 `tool_calls` 相关用例 ≥ **1**。
- [x] **AC2（live：一个回合按工具帧切段）** 在 `server/modules/providers/list/agy/host/agy-host-driver.provider.ts` 实现段边界后，新增 `server/modules/providers/tests/agy-turn-segments.test.ts`（fake ACP 臂，复用 `fixtures/fake-agy.mjs`）：一个回合发出 `agent_message_chunk ×2 → tool_call → agent_message_chunk ×2`，断言捕获到的帧序列里 `stream_end` 出现 **2** 次、两个 `blockKey` **不相同**、第一个 key 的 `stream_delta` 全部落在前两帧（文本不跨段）。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-turn-segments.test.ts` **退出码 0**。
- [x] **AC3（核心：刷新前后行数相等且逐字相同——含顺序）** 新增 `src/modules/chat/tests/turnRowGranularity.test.tsx`：以本条 Proposal 里那条真实回合为夹具（三段正文 77 / 23 / 2741），先按段 key 投递 live 帧，断言 `rows.filter(r => r.kind === 'text' && r.role === 'assistant')` 的正文行**序列**为 `[段1, 段2, 正文]`；再让 `sessionMessages` 返回按 AC1 规则归一化的历史行并 `fetchFromServer`，断言刷新后的正文行**序列逐字相同、条数相同**（`JSON.stringify(before) === JSON.stringify(after)`）。判据：`npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` **退出码 0**，且输出里可见该用例名。
- [x] **AC4（零 thinking 行时同样成立）** 同一文件新增用例：两侧都**不含任何 thinking 行**（`ce6f8ee9f` 之前的历史形状），重复 AC3 的序列断言。判据：同一命令 **退出码 0**，输出里可见该用例名；且该用例的夹具中 `thinking` 行数为 **0**（用例内断言）。
- [x] **AC5（反假臂 1：恢复「工具步丢正文」必须变红）** 临时把 `agy-transcript-normalize.ts` 改回「`toolCalls.length > 0` 就 return（丢正文）」，重跑 AC3 的命令，记录**退出码 1** 与失败断言原文；随后 `git checkout -- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts` 复原，`git diff -- server/ src/` 为空且该命令复绿。判据：Evidence 里同时贴出「变红读数（退出码 + 断言原文）」与「复原后复绿读数」。
- [x] **AC6（反假臂 2：一段一 key 被退回成整回合一个 key，或时间戳每次重盖，必须变红）** 任选其一实施并记录：（i）把驱动段 key 退回整回合一个（`segments` 不递增）；（ii）把 `useSessionStore.ts:1793` 的 `existing?.timestamp ?? timestamp` 改成每次 flush 重盖 `timestamp`。任一变体下 AC3 的命令必须**退出码 1**，并记录失败断言原文。（若 (ii) 在方案 A 落地后确实不再具备区分力，允许改用 (i) 并在 Evidence 里写明「(ii) 已无区分力」的实测依据——不允许两条臂都不打就直接写「已验」。）复原后 `git diff -- server/ src/` 为空并复绿。
- [x] **AC7（既有 block-key 契约不被打破）** 复跑 `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` **退出码 0**。若因分段导致该文件的契约必须改写，改写后必须仍保留它最后两条对照用例（「相邻同文本仍折叠」「两个不同回合文本相同仍是两块」），并在 Evidence 里说明改了哪一条、为什么、反例仍在。
- [x] **AC8（真实页面 + 场景报告，UI DoD）** 隔离实例（`AGY_BIN=<fake-agy.mjs 副本>`、隔离 `HOME`/`DATABASE_PATH`、真实 `AgyHostDriver` ACP 路径）跑一个「说 → 调工具 → 说」的回合：（a）live 读数 = 正文行数 N、每行文本；（b）整页 reload 后同一读数；（c）`{live: rows, refreshed: rows}` 逐字相等，且两段叙述（77 / 23 字符）在刷新后**仍在**；（d）`node scripts/scenarios/agy-turn-row-parity.json` 报告 exit 0。截图与 `report.json` 落 `tmp/`。判据：报告文件存在、exit 0、Evidence 贴出两端读数与截图路径。
- [x] **AC9（残差边界：实测结论是「不存在」，钉住真实形状）** 原假设立足于本会话 step `2739`（2422 字符）与 `2741`（153 字符）「相邻且都只有正文、中间无工具调用」，怀疑同一回合内两段正文之间没有边界帧。用 agy 会话库 `steps.metadata` 的 turn 字段实测：`2739` → turn `3f835638-16ab-4ae5-a341-4dd49542a0a3`，`2741` → turn **`6c7d4f01-9b3b-4687-9040-63abdc712db9`**，中间 `2740` 是 `SYSTEM_MESSAGE`（后台任务通知，`priority=MESSAGE_PRIORITY_HIGH`）。**两步属于两个不同回合**，假设被证伪。全量复核：22 个回合 / 114 条 assistant 正文行中，18 个回合 ≥ 2 个正文步；**每一个回合内相邻正文对之间都有工具帧**（或较早那步自身带 `tool_calls`），零反例。边界帧因此就是 driver 已有的**回合终态**（`stream_end` + prompt reply），无需改 driver。用例钉住真实形状：同一 session 连发两个纯正文 prompt ⇒ 两个 `stream_delta`、两个不同 `blockKey`、两个 `stream_end`；live / mixed / reloaded 三端正文序列逐字相同且各 1 行。判据：`npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` **退出码 0** 且输出含该用例名；Evidence 有帧序列读数。

## DoD

1. **真实对象被真的操作过**：在运行中的页面上，同一个回合不刷新时正文**只出现一次**（叙述行 + 正文行按序），刷新后**行数与文本逐字不变**——两端读数与 `transcript` 的 `content` 对得上，不是「测试是绿的」。
2. **叙述没有丢**：`step 2987` 的 77 字符与 `2991` 的 23 字符在 live 与刷新后**都存在**且逐字相同。这一条是「叙述保留」裁定的落地判据；只满足「正文不重复」而叙述消失，本条不算完成。
3. **两条反假臂都真的红了并已复原**：AC5 与 AC6 的失败读数与复原后复绿读数同时在场，`git diff -- server/ src/` 为空。
4. **残差边界有实测读数**：AC9 的帧序列与结论在场（结论是「假设证伪、零反例」）；无「应当 / 大概」字样。
5. **产物齐**：AC8 的 live / refreshed 截图、场景 `report.json` 与检查点截图，全部在 `tmp/` 并有路径。
6. **不引入新的重复通道**：两个不同回合文本相同仍画两块（AC7 的对照用例为证）；思考行仍不占正文 key。

## Evidence

**实现。** (1) driver：`ActiveTurn` 带 `turnKey` + 段级 `blockKey` + `segmentSerial`；`tool_call`/`tool_call_update` 到达时先对当前段发 `stream_end`，再 `++segmentSerial` 并把后续 chunk 落到 `agy-{session}-{turn}-{segment}`；回合终态 `stream_end` 落最后一个段 key；回合归属按 `turnKey` 判定（不再用段 key）。(2) history：`normalizeAgyTranscriptRow` 先推 thinking、再推 `agy-assistant-{step}` 正文、最后推 `tool_use`；「有 tool_calls 就 return」分支删除。(3) store：`pruneRealtimeSupersededByServer` 对**已定稿、带 blockKey** 的 live assistant text 行，若其自身回合的历史已逐字承载该文本，则退休该 live 行并把 blockKey 交给幸存的历史行（`getIntrinsicMessageKey` 以 blockKey 打头，故不重新 key）；未带 key 的 live 行保持原「永不退休」规则（`adjacentEchoCollapse` 的 settled 身份契约不变）。`turnEchoMembership.ts` 新增 `findAssistantTextEchoInSameTurnOnServer`，既有 boolean helper 委托它。

**AC1** `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-thinking.test.ts` → exit 0，6 tests pass。新增：
- `a step that spoke AND acted yields its prose before its tool rows`：行数 = 1 + 1 + 2，`['text:agy-assistant-7','tool_use:agy-tool-7-0','tool_use:agy-tool-7-1']`；
- `the file read draws a spoke-and-acted step as prose then tools, in order`：文件读取路径同一排序，`toolResult` 折叠后为 `['text:agy-user-0','text:agy-assistant-1','tool_use:agy-tool-1-0']`。
文件内 `tool_calls` 相关用例 ≥ 1（grep `tool_calls` 命中 3 处）。

**AC2** `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-turn-segments.test.ts` → exit 0，2 tests pass。读数：4 个 `stream_delta`，前两帧 key1、后两帧 key2，key1≠key2；`stream_end` = **2**，keys `[key1, key2]`；tool_use 帧位于 deltas[1] 与 deltas[2] 之间；第一段文本 = `first segment, both frames in one block.`，第二段 = `second segment, split by the tool frame.`。

**AC3** `npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` → exit 0，2 tests pass，输出可见 `draws [narration, narration, body] live, when the history lands, and after a reload`。live 帧来自**真实 `AgyHostDriver` + `fake-agy.mjs`**（`FAKE_AGY_SEGMENTS`），历史行来自**真实 `normalizeAgyTranscriptRow`**（子进程 tsx 跑产品代码），所以 AC5/AC6 的变异臂能真正打到产品面。三段正文源长度 77 / 23 / 2741；live 序列 = `[N1, N2, BODY]`，mixed（历史落到同一 store）与 reloaded（新 store 只喂历史）都 `JSON.stringify` 逐字相等。

**AC4** 同一命令 exit 0，用例 `holds the same parity when neither side draws a thinking row` 在输出中可见；夹具与两个 store 两侧 `thinking` 行数均为 **0**（用例内断言）。

**AC5（反假臂 1）** 临时把 normalize 改回「`toolCalls.length > 0` 就 return」：`ARM_AC5_EXIT=1`，2 failed，断言原文：
`AssertionError: the history landing beside the live rows must not change the prose sequence; got: thinking:agy-thinking-1 → tool_use:agy-tool-1-0 → thinking:agy-thinking-3 → tool_use:agy-tool-3-0 → thinking:agy-thinking-5 → text:agy-assistant-5 → text:live:agy-row-parity-session:1 → …`
复原：`git checkout -- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts`，`git diff -- server/ src/` 行数 = **0**；复绿 `2 passed`。

**AC6（反假臂 2）** 先测 (ii)：把 `timestamp: existing?.timestamp ?? timestamp ?? new Date().toISOString()` 改为每次重盖 `timestamp` ⇒ `ARM_AC6_II_EXIT=0`（2 passed）——**实测已无区分力**：方案 A 落地后段行由 blockKey 承担，且 store 按「本回合历史逐字承载」退休已定稿的带 key live 行，时间戳不再决定折叠。故改用 (i)：`advanceSegment` 退回不递增（整回合一个 key）⇒ `ARM_AC6_I_EXIT=1`，2 failed，断言原文：
`AssertionError: live must draw the three segments once each, in order; got: thinking:thinking_99bc04a7… → text:live:agy-row-parity-session:1 → tool_use:call_fake_segments_0ec26c60 → thinking:… → tool_use:… → thinking:…`（整回合只落 1 行正文，后续 chunk 被已定稿行挡住）。
复原：`git checkout -- server/modules/providers/list/agy/host/agy-host-driver.provider.ts`，`git diff -- server/ src/` = **0**；复绿 `2 passed`。

**AC7** `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` → exit 0，**11 tests pass**；该文件未改写，最后两条对照用例（`already collapses the same pair when no tool row sits between them`、`keeps two different turns that read the same as two replies`）原样在列。回归同跑：`adjacentEchoCollapse` 5 pass、`agyThinkingBeforeBody` 6 pass、`pendingDeliveriesSnapshot` 15 pass；`agy-resident-acp` + `agy-acp-thinking-block` + 两个 AC1/AC2 文件共 18 server tests pass。

**AC8（真实页面，隔离实例）** 隔离 `HOME`/`DATABASE_PATH`（`tmp/ac8/home`，`RESIDENT_RESTORE` 等价关闭：`CLAUDE_SESSION_SCOPE_SWEEP=off`、无 systemd scope），`AGY_BIN=<fake-agy.mjs 副本>`，tsx server `:3411` + vite dev `:5491`（代理 `/api`），真实 `AgyHostDriver` ACP 路径。页面由真实 Playwright/Chromium 驱动（本会话无 MCP 浏览器工具，读数同义），prompt = `FAKE_AGY_SEGMENTS: say, act, say`：
- (a) LIVE（turn 完成、未刷新；含完成后的历史刷新落地）：assistant 行 **4** 行 = 1 个 Think 行 + 3 段正文（73 / 23 / 2739 渲染字符；源 77 / 23 / 2741，差值是 markdown 去掉反引号）。正文出现次数 = **1**。
- (b) reload 后 assistant 行 **4** 行，正文同样 3 段、正文出现 **1** 次。
- (c) `live` 与 `refreshed` `JSON.stringify` **逐字相等**（`liveEqualsRefreshed=true`、`liveProseEqualsRefreshedProse=true`）；两段叙述刷新后仍在（`narrationsPresentAfterReload=true`）；prose 与 `transcript_full.jsonl` 的三条 PLANNER_RESPONSE `content` 归一化后逐字一致（`liveMatchesTranscript=true`、`refreshedMatchesTranscript=true`、`transcriptProseCount=3`）。transcript：`tmp/ac8/home/.gemini/antigravity-cli/brain/c05ee2a0-0ea7-4d0f-9bde-be2764402127/.system_generated/logs/transcript_full.jsonl`。
- (d) `node scripts/ui-scenario.mjs scripts/scenarios/agy-turn-row-parity.json --base-url http://127.0.0.1:5491 --auth-token <token> --project agy-parity --session "FAKE_AGY_SEGMENTS: say, act, say"` → **exit 0**，`passed (2 steps, 13427ms, 2 checkpoint(s))`；报告 `tmp/ac8/scenario/report.json`，检查点 `tmp/ac8/scenario/step-1-open-session.png`、`tmp/ac8/scenario/step-2-reload.png`。报告的 step-1/step-2 正文读数逐字相等（`tmp/ac8/parity.json`：`equal=true`，`bodyOccurrencesRefreshed=1`）。
- 产物：`tmp/ac8/probe-report.json`、`tmp/ac8/parity.json`、截图 `tmp/ac8/live.png`、`tmp/ac8/refreshed.png`、场景报告 + 2 张检查点。

**AC9（残差边界：假设被实测证伪）** 两步的回合归属来自 agy 会话库的 `steps.metadata`（field 12 = turn id），不是推断：
```
2739 type=15  turn=3f835638-16ab-4ae5-a341-4dd49542a0a3  contentLen=2422 tools=0
2740 type=101 turn=6c7d4f01-9b3b-4687-9040-63abdc712db9 SYSTEM_MESSAGE
2741 type=15  turn=6c7d4f01-9b3b-4687-9040-63abdc712db9  contentLen=153  tools=0
```
`2740` 是后台任务 `task-2728` 的完成通知（`priority=MESSAGE_PRIORITY_HIGH`）；它开启了一个**新回合**，`2741` 就是这个新回合的回复。所以「同一回合内两段相邻纯正文」在真实数据里**不存在**。

边界帧读数（用一个临时探针跑真实 `AgyHostDriver` + `fake-agy.mjs`，同一 session 连发两个纯正文 prompt；探针用完即删，读数如下）：
```
stream_delta:agy-agy-two-turns-session-1-1
stream_end:agy-agy-two-turns-session-1-1
stream_delta:agy-agy-two-turns-session-2-1
stream_end:agy-agy-two-turns-session-2-1
stream_delta count = 2 | distinct blockKeys = 2 | stream_end count = 2
```
全量复核（22 回合 / 114 条 assistant 正文行）：`turns with >=2 prose steps: 18`，而「回合内相邻正文对之间没有工具帧」的计数 = **0**。

用例落在 `src/modules/chat/tests/turnRowGranularity.test.tsx` 的 `two consecutive prose-only turns keep one prose row each across a refresh`：先断言 `deltas.length === 2` 与 `keys.size === 2`（没有这两个断言，下面的 parity 会被「单行」轻易满足），再断言 live / mixed / reloaded 三端正文序列 `['turn one says this.','turn two says something else.']` 逐字相同、各 1 行。

**AC9 假臂（证明该用例真有区分力，不是空转的绿）**
- 臂 A：`turnKey` 退回不递增（`++this.turnSerial` → `this.turnSerial`）⇒ `ARM_TURN_SERIAL_EXIT=1`，失败断言 `assert.equal(keys.size, 2, 'the two turns must not share a block key')`，`- Expected 2 / + Received 1`（两个回合共用一个 blockKey）。复原后 `3 passed`。
- 臂 B：把 store 的「已定稿带 key 的 live 行按本回合历史退休」整段短路（`if (false && …)`）⇒ `ARM_STORE_EXIT=1`，3 failed，断言原文：`the history landing beside the live rows must not change the prose sequence; got: text:agy-assistant-11 → text:agy-assistant-13 → text:live:agy-row-parity-session:7 → text:live:agy-row-parity-session:8`（正文各两份）。复原后 `3 passed`。
- 本条改动后的回归：`turnRowGranularity` 3 pass；`echoSeparatedByToolRow` 11 + `adjacentEchoCollapse` 5 + `agyThinkingBeforeBody` 6 = 22 pass；`agy-turn-segments` 2 + `agy-transcript-thinking` 6 = 8 pass；`agy-contract` 13 + `agy-custom-endpoint` 9 + `agy-permission-bridge` 7 + `agy-resident-acp` 7 全 pass；`npm run typecheck` exit 0；`oxlint` 0 warning / 0 error。

**DoD** 0) 残差边界的实测读数在场：AC9 的 turn 归属、帧序列与「零反例」全量复核均在上文，无「应当 / 大概」；1) 不刷新时正文出现 1 次、reload 后行数/文本逐字不变，两端与 transcript 对得上（见 AC8 (a)(b)(c)）；2) 77/23 两段叙述 live 与刷新后都在且逐字相同（`narrationsPresentAfterReload=true`）；3) 两条反假臂均实测变红并复原，`git diff -- server/ src/` = 0；4) 产物路径齐全（见上）；5) `echoSeparatedByToolRow` 11 tests 全绿、思考行仍用 `#thought` 命名空间（`agy-acp-thinking-block` 3 tests 绿）。

**静态门。** `npm run typecheck` exit 0；`oxlint` 改动文件 0 error；`architecture-ratchet.test.ts` 6 tests pass——`agy-host-driver.provider.ts` 由 798 → 863 行（原在 800 线下），按机制登记进 `oversizeFiles` 基线并在 `note` 以 RECORDED CHANGE 说明（该基线只允许下降）。

该轴仍暗,理由: 本任务只在既有 agy 归一化/驱动/store 归约内改行为，未新增或移动模块/包边界，L_D/L_G 无变化可读。

## Touches

- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/tests/agy-transcript-thinking.test.ts
- server/modules/providers/tests/agy-turn-segments.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/utils/session/turnEchoMembership.ts
- src/modules/chat/tests/turnRowGranularity.test.tsx
- scripts/scenarios/agy-turn-row-parity.json
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-agy-acp-turn-row-granularity-mismatch.md
