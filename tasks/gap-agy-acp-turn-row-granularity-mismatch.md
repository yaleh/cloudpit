---
id: gap-agy-acp-turn-row-granularity-mismatch
title: agy 同一段正文在 Think 前后各出现一次：live 一回合一行（累计 2841
  字符、首块时刻）与历史一步一行（丢工具步正文）粒度不同构，须按 tool_call 切段 + 历史先出正文行
status: ready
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

**不是 `ce6f8ee9f` 引入的（已跑反例臂）。** 把 thinking 行**全部去掉**再回放同一回合（即 `ce6f8ee9f` 之前的历史形状），`rows containing BODY: 2` 依旧成立。该提交只把两份之间的间隔从「一条叙述行」换成「一串 Think 行」，让重复肉眼可见；它改的是 thinking 侧，正文侧一字未动。

**为什么是常态而不是长尾。** 本会话 19 个用户回合，每回合「有正文的步」数为 `4,1,0,6,5,6,5,9,8,6,10,3,3,8,6,6,3,4,0` —— **16 个回合 ≥ 2 步**。即绝大多数回合的 live 行都是多步拼接的超串。

**生产环境就是修复前行为（已逐条核对，不是假定）。** 线上 `dist-server/build-info.json` 为 `787d1c36e`。逐项 `git diff 787d1c36e..HEAD` 核对结果：(i) `agy-host-driver.provider.ts` 自该构建有 +14/−8，但 `blockKey` 生成行与 `turnSerial` **不在改动范围内**（diff 里两者零命中），所以机制 (a) 仍是线上行为；(ii) `agy-transcript-normalize.ts` 在该构建之后**零提交**（`git diff --stat` 空），机制 (b) 原样；(iii) `useSessionStore.ts` 有新增（即前置任务的思考折叠），但 `sameReply`、`timestamp: existing?.timestamp ?? timestamp`、`isLiveRowId` 的「永不退休」三条**一行未动**（逐行 grep 零命中），所以 (c)(d)(e) 原样。

**选定方案 A（人的裁定，2026-12-09）：「叙述保留」，两头都改。**

1. **driver 侧：段边界 = 工具帧。** `tool_call` / `tool_call_update` 到达时关掉当前段——对当前 key 发 `stream_end`、`++segmentSerial`、新 key 为 `agy-{session}-{turn}-{segment}`。段边界是 driver 自己能观测的事实，不需要 agy 提供 block id。
2. **history 侧：先出正文行，再出工具行。** 改写 `agy-transcript-normalize.ts:114` 那个「有 tool_calls 就 return」的分支，使带 `content` 的步**先** push `agy-assistant-{step}` 再 push `tool_use` 行。

做完这两条，live 与历史**行对行同构**，`blockKey` 的 join 直接生效，不再依赖任何文本相等判断。

**必须保住的既有不变式（已被前一条任务实现，不要退回）。** 思考帧**带自己的 key**，不是不带：`agy-acp-normalize.ts` 的 `agyThoughtBlockKey()` 返回 `` `${blockKey}#thought` ``（`THOUGHT_BLOCK_KEY_SUFFIX`），与正文 key 命名空间天然不相交，`agy-acp-thinking-block.test.ts` 钉住这条。因此本条切段时，**思考 key 要随段 key 一起变**（`{segmentKey}#thought`）：store 的 `breaksThoughtSegment()`（`useSessionStore.ts:1617`）已把 `tool_use`/`tool_result` 当作思考段边界，段 key 跟着切正好与它同构；若只切正文 key 而思考仍挂在回合级 key 上，就会出现「新段的思考被折回上一段」的矛盾。

**叙述必须保留（这是本条的验收之一，不是可选项）。** 现状是 step 2987 的 77 字符、2991 的 23 字符「只在流式时可见、刷新后消失」——这是被本条重复症状盖住的第二个缺陷。方案 A 顺手修掉它：这两段成了独立的历史正文行。任何「让 live 行整体退休」的收敛都必须以「刷新后这两段仍在」为红线，否则等于把「叙述丢失」固化成设计。

**已知残差边界（必须实测决定，不许假定）。** 本会话确有两步**相邻且都只有正文、中间无工具调用**：step `2739`（2422 字符）紧接 `2741`（153 字符），后者是后台任务完成通知触发的续写。按方案 A，driver 只在**工具帧**上切段，这种回合里 live 仍是一行（拼接），而历史是**两行**（每步一行）——本条的 AC3 判据在这种回合上仍不成立。两步之间 ACP 是否真有一帧可作边界（`usage_update`？新的 `session/prompt`？根本没有？）**必须实测**，不得推断。AC9 要求的正是这个读数与随之而来的对比。

**明确不做（防范围蔓延）。**

- ⛔ 不把 `dedupeAdjacentAssistantEchoes` 放宽成包含/前缀关系。已被既有 AC 明令禁止：包含关系会吃掉「先说结论再展开」的半个回复。若要放宽，必须同时给出「两个回合文本相同仍画两块」的反例。
- ⛔ 不改 `Reasoning.tsx` 的标签文案、不给 thinking 行补 `duration`——那是已完成任务的范围。
- ⛔ 不改 `workSegments.ts` 的合并规则。
- ⛔ 不为换绿删断言、加 retries、把判据降级成 grep 某个字符串。
- ⛔ AC 不得使用裸 `bash scripts/test.sh`（用单文件命令收窄）。

<!-- dedup-ref -->
**去重与合并判断。** 同机制检索（按机制而非症状词）：`tasks/` 下无任何 open 任务以「live 行粒度 vs 历史行粒度不同构」为机制立案。相关但机制不同：[[gap-agy-acp-thought-rows-one-per-chunk]]（**已 done**，思考帧归约成一行的思考侧，本条沿用它的 key 策略，不再重复做）、[[gap-agy-acp-turn-step-budget]]（done，同一事实按 step 预算量）、[[gap-chat-stream-block-join-by-key]]（done，建立了「按 key 一块一实体」，本条正是该隐含假设「一个 key = 一块」被 agy 的回合级 key 打破）、[[gap-chat-dedupe-missing-text-to-stream-delta-adjacency]]（done，补 `(text→stream_delta)` 邻接，仍以逐字相等为前提）。合并判断：**separate**。理由：前置任务已落盘且被 fan-in 翻 done（commit `6a7062a5a`），改它只会丢掉已完成的 AC 与证据；本条接受面独立（「刷新前后有序序列逐字相同」），且它只能在前置的 key 策略存在之后写。前置关系已由 `depends_on` 表达并已解险（前置 `done`）。

## Plan

1. **服务端归一化（history）**：`agy-transcript-normalize.ts` 把正文行提到工具分支之前，使 `content + tool_calls` 的步产出「`agy-assistant-{step}` 然后 `tool_use…`」的有序行，`normalizeMessage` 单行路径与文件读取路径保持同一词汇、同一顺序（`agy-transcript-thinking.test.ts` 的第 3 条读数已钉住这个同构要求）。
2. **驱动分段（live）**：`agy-host-driver.provider.ts` 在 `tool_call` / `tool_call_update` 帧到达时关闭当前段（对当前 key 发 `stream_end`、分配新段 key），回合结束仍只发一次终态 `stream_end`；`blockKey` 格式带 turn 与 segment 两级。传结 `normalizeAgyAcpUpdate` 的 `blockKey` 用当前段 key，于是思考 key 自动变成 `{segmentKey}#thought`。
3. **store 侧核对**：`updateStreaming` / `finalizeStreaming` / `computeMerged` 不新增按文本比较的分支——分段由 key 承担。若 `finalizeStreaming` 的「按 key 找 `stream_delta` 行」在段切换后找错行，只允许修「找哪一行」，不允许引入包含比较。
4. **实测残差边界**：用真实或假 ACP 回放一个「说 → 说（无工具）」的双步回合，看两步之间到底有什么帧；据此决定是否需要一个「非工具也切段」的规则，并把结论写进 AC9 的 Evidence。
5. **测试**：服务端两处（归一化顺序、驱动帧序列），前端一处（live 三行 vs 历史三行的有序序列逐字相同 + 零 thinking 行同断言）。
6. **真实页面**：隔离实例跑一个「说 → 调工具 → 说」的假 ACP 回合，读数 live / 刷新两次的行序列，截图落 `tmp/`，并跑场景报告。

## AC

- [ ] **AC1（history：带工具调用的步不再吞正文）** 改写 `server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts`：`PLANNER_RESPONSE` 同时带 `content` 与 `tool_calls` 时，产出行序为「thinking（若有）→ `agy-assistant-{step}` 正文 → `tool_use…`」。在 `server/modules/providers/tests/agy-transcript-thinking.test.ts` 追加用例：一个 `content + tool_calls` 的 step ⇒ 行数 = 1 + 内容行数 + 工具数，且 `agy-assistant-<step>` 出现在第一个 `tool_use` 之前。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-transcript-thinking.test.ts` **退出码 0**；该文件内 `tool_calls` 相关用例 ≥ **1**。
- [ ] **AC2（live：一个回合按工具帧切段）** 在 `server/modules/providers/list/agy/host/agy-host-driver.provider.ts` 实现段边界后，新增 `server/modules/providers/tests/agy-turn-segments.test.ts`（fake ACP 臂，复用 `fixtures/fake-agy.mjs`）：一个回合发出 `agent_message_chunk ×2 → tool_call → agent_message_chunk ×2`，断言捕获到的帧序列里 `stream_end` 出现 **2** 次、两个 `blockKey` **不相同**、第一个 key 的 `stream_delta` 全部落在前两帧（文本不跨段），且第四个帧的思考 key 为 `{第二段 key}#thought`。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-turn-segments.test.ts` **退出码 0**。
- [ ] **AC3（核心：刷新前后行数相等且逐字相同——含顺序）** 新增 `src/modules/chat/tests/turnRowGranularity.test.tsx`：以本条 Proposal 里那条真实回合为夹具（三段正文 77 / 23 / 2741，每段后接一个工具帧），先按段 key 投递 live 帧，断言 `rows.filter(r => r.kind === 'text' && r.role === 'assistant')` 的正文行**序列**为 `[段1, 段2, 正文]`；再让 `sessionMessages` 返回按 AC1 规则归一化的历史行并 `fetchFromServer`，断言刷新后的正文行**序列逐字相同、条数相同**（`JSON.stringify(before) === JSON.stringify(after)`）。判据：`npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` **退出码 0**，且输出里可见该用例名。
- [ ] **AC4（零 thinking 行时同样成立）** 同一文件新增用例：两侧都**不含任何 thinking 行**（`ce6f8ee9f` 之前的历史形状），重复 AC3 的序列断言。判据：同一命令 **退出码 0**，输出里可见该用例名；且该用例的夹具中 `thinking` 行数为 **0**（用例内断言）。
- [ ] **AC5（反假臂 1：恢复「工具步丢正文」必须变红）** 临时把 `agy-transcript-normalize.ts` 改回「`toolCalls.length > 0` 就 return（丢正文）」，重跑 AC3 的命令，记录**退出码 1** 与失败断言原文；随后 `git checkout -- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts` 复原，`git diff -- server/ src/` 为空且该命令复绿。判据：Evidence 里同时贴出「变红读数（退出码 + 断言原文）」与「复原后复绿读数」。
- [ ] **AC6（反假臂 2：一段一 key 被退回成整回合一个 key，或时间戳每次重盖，必须变红）** 任选其一实施并记录：（i）把驱动段 key 退回整回合一个（`segments` 不递增）；（ii）把 `useSessionStore.ts:1793` 的 `existing?.timestamp ?? timestamp` 改成每次 flush 重盖 `timestamp`。任一变体下 AC3 的命令必须**退出码 1**，并记录失败断言原文。（若 (ii) 在方案 A 落地后确实不再具备区分力，允许改用 (i) 并在 Evidence 里写明「(ii) 已无区分力」的实测依据——不允许两条臂都不打就直接写「已验」。）复原后 `git diff -- server/ src/` 为空并复绿。
- [ ] **AC7（既有 block-key 契约不被打破）** 复跑 `npx vitest run src/modules/chat/tests/echoSeparatedByToolRow.test.tsx` **退出码 0**。若因分段导致该文件的契约必须改写，改写后必须仍保留它最后两条对照用例（「相邻同文本仍折叠」「两个不同回合文本相同仍是两块」），并在 Evidence 里说明改了哪一条、为什么、反例仍在。
- [ ] **AC8（真实页面 + 场景报告，UI DoD）** 隔离实例（`AGY_BIN=<fake-agy.mjs 副本>`、隔离 `HOME`/`DATABASE_PATH`、真实 `AgyHostDriver` ACP 路径）跑一个「说 → 调工具 → 说」的回合：（a）live 读数 = 正文行数 N、每行文本；（b）整页 reload 后同一读数；（c）`{live: rows, refreshed: rows}` 逐字相等，且两段叙述（77 / 23 字符）在刷新后**仍在**；（d）`node scripts/scenarios/agy-turn-row-parity.json` 报告 exit 0。截图与 `report.json` 落 `tmp/`。判据：报告文件存在、exit 0、Evidence 贴出两端读数与截图路径。
- [ ] **AC9（残差边界：相邻两个纯正文步）** 用本会话真实样本（step `2739` 2422 字符、`2741` 153 字符，无工具介于其间）回放，回答并写出两件事：（a）**实测读数**——这两步之间 ACP 流里到底有哪些帧（贴出帧序列，不能写「应当没有」）；（b）**结论**——若存在可用边界帧，就在 driver 里把它也当段边界并让 AC3 的序列断言在这个双步回合上同样成立（新增用例）；若不存在，则在本任务 Evidence 里写成显式残差（附帧序列读数），并在 `turnRowGranularity.test.tsx` 里加一条钉住当前行为的用例＋注释说明为何不能收敛，**不得**靠把这两步合成一步（那会改动历史粒度，超出本条范围）。判据：`npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` **退出码 0** 且输出里含该用例名；Evidence 里有非空的帧序列读数。

## DoD

1. **真实对象被真的操作过**：在运行中的页面上，同一个回合不刷新时正文**只出现一次**（叙述行 + 正文行按序），刷新后**行数与文本逐字不变**——两端读数与 `transcript` 的 `content` 对得上，不是「测试是绿的」。
2. **叙述没有丢**：`step 2987` 的 77 字符与 `2991` 的 23 字符在 live 与刷新后**都存在**且逐字相同。这一条是「叙述保留」裁定的落地判据；只满足「正文不重复」而叙述消失，本条不算完成。
3. **两条反假臂都真的红了并已复原**：AC5 与 AC6 的失败读数与复原后复绿读数同时在场，`git diff -- server/ src/` 为空。
4. **残差边界有实测读数**：AC9 的帧序列与结论在场；无「应当 / 大概」字样。
5. **产物齐**：AC8 的 live / refreshed 截图、场景 `report.json` 与检查点截图，全部在 `tmp/` 并有路径。
6. **不引入新的重复通道**：两个不同回合文本相同仍画两块（AC7 的对照用例为证）；思考行仍不占正文 key。

## Touches

- server/modules/providers/list/agy/sessions/agy-transcript-normalize.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/tests/agy-transcript-thinking.test.ts
- server/modules/providers/tests/agy-turn-segments.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat/tests/turnRowGranularity.test.tsx
- scripts/scenarios/agy-turn-row-parity.json
- tasks/gap-agy-acp-turn-row-granularity-mismatch.md
