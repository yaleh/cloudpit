---
id: gap-chat-turn-range-assumes-user-row
title: 回合范围定位假定「回合必有 user 行」：system-message 触发的回合（22 组里 2 组）正文被算进上一个用户回合的范围，现靠语料形状侥幸成立
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
<!-- dedup-ref --> 机制去重（立案时实测，按机制不按关键词）：本仓 `grep -lF turnEchoMembership tasks/*.md` 与 `grep -lF useSessionStore.ts tasks/*.md` 的命中里，在飞（todo/ready）为 **0** 条；命中的都是已 done 的其它机制（`gap-activity-send-retry-duplicates-user-row`（重试去重）、`gap-debug-agent-typed-turn-writes-no-user-row`（debug agent 写盘不写 user 行）、`gap-live-voice-caption-row-sorts-above-real-user-row`（排序）——三者都不涉及「按 user 行数定位回合范围」，不重合。`task-granularity-advice --touches useSessionStore.ts --touches turnEchoMembership.ts --touches turnRowGranularity.test.tsx` 报 `peers: []`、`mentions: []`。与刚落地的 `gap-agy-acp-turn-row-granularity-mismatch`（done）是同一文件的**不同机制**：那条管「一行一个段落」的粒度，本条管「这段属于哪个回合」的划界；前者不改定位算法、后者不改分段。separate（理由：验收互相独立，且前者已 done）。

## Finding

**症状（会话 `fa7c8f24-31e8-400f-9bce-2619a73e63f6` 全量清点得出）。** 把 `steps.metadata` 第 12 个字段（回合 UUID）当分组键清点该会话的 3015 步：**22 个回合组、22 段连续 run**，每个 run 的边界都是 `USER_INPUT`（type 14）或 `SYSTEM_MESSAGE`（type 101）。其中 **2 组不含任何 `USER_INPUT` 行**，例如 `6c7d4f01-9b3b-4687-9040-63abdc712db9` 由一个后台任务完成通知触发（`priority=MESSAGE_PRIORITY_HIGH`），它的第一步就是 `SYSTEM_MESSAGE`。

**机制（读代码核实）。** `src/modules/chat-session/utils/session/turnEchoMembership.ts` 用两步定位「一个 live 行属于哪个回合」：

1. `userTurnOrdinalBefore()` 在按时间合并的视图里数**前面有几个 user 行**，得出序号；
2. `findServerTurnRangeByOrdinal()` 在历史页里找到同样序号的 user 行，把它到下一个 user 行之间的行当作那个回合的范围。

两步都以「回合一定以 user 行开头」为前提。对 system-message 触发的回合，这个前提不成立：它没有 user 行，序号只能借上一个 user 回合的，于是它的 assistant 正文落进了**上一个用户回合的范围**。`useSessionStore.ts` 的 `pruneRealtimeSupersededByServer` 正是拿这个范围判 `isAssistantTextEchoedInSameTurnOnServer` / `isThinkingEchoedInSameTurnOnServer` / `findAssistantTextEchoInSameTurnOnServer`（后者还会把 blockKey 递给被保留的那一行）。

**实测后果：目前不报错，但是偶然的。** 该会话这 2 组的正文恰好与上一个用户回合的正文不同，且两条 live 行落在同一个（错的）范围里，于是「没多画、没少画」的结果仍成立。也就是说：**判据成立靠的是语料形状，不是机制。** 反例只需「相邻两回合说了同样的话」——那是这个项目里天天发生的事（「继续」「好」「yes」），一旦重复，上一个回合的历史行就会被当作本条 live 行的回声而提前退休，屏幕上少一行；或者反过来，两条 live 行被同一段历史当成两份回声，退休边界丢一行。

**为什么这是缺陷而不是「可接受的近似」。** 代码自己的注释把代价写明了：「retiring too little draws the same reply twice, and retiring too much drops a turn that the page never reached」。它把「一个回合一定有一个 user 行」当成了不需要声明的公理——而该会话的 22 组里有 2 组（约 9%）直接违反它。这个前提既没写进注释，也没有任何用例钉住它。

**正确的边界不计 user 行。** 该会话的回合边界在数据里是现成的：`steps.metadata` 第 12 字段是回合 UUID，每个回合在步骤序列里是一段连续 run，run 的边界是 type 14/101 而不是「第 N 个 user 行」。所以修法不是「再加一个 user 近似」，而是让定位读回合标识本身（或至少把「无 user 行」的 run 当成独立回合，而不是并回上一个）。

## AC

- [x] AC1 红态基线（先写判据、改动前跑）：构造一个含「无 `USER_INPUT` 行的回合」的语料（形状同 `6c7d4f01…`：`SYSTEM_MESSAGE` 开头、后接 assistant 正文），断言该正文的回合归属等于**它自己的**回合；现状必须红，且红得可读数——把两边算出的回合序号（或范围边界行号）原样记进证据，不是一句 `expected true / received false`。
- [x] AC2 负向对照（防「一修就全并」）：两个各带 `USER_INPUT` 的相邻回合、正文**逐字相同**，改动后仍各自归各自回合；这一腿在改动前就绿，改动后必须继续绿（否则修法把两个真回合并成了一个）。
- [x] AC3 改动后的正文归属落点：对同一个无 user 行的回合，live 行、混合态（历史已到 + live 仍在）、刷新后三种读数里，该回合的正文行数均为 1 且逐字相同（`JSON.stringify` 相等），不因刷新而增减。
- [x] AC4 既有契约不被打红：`npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx` 的 3 个用例（含刚落的「两回合各一行」与「无 thinking 行」腿）仍绿；`src/modules/chat/tests/` 下 `echoSeparatedByToolRow` / `adjacentEchoCollapse` / `agyThinkingBeforeBody` 三组仍绿。
- [x] AC5 取假形态（红必须落在定位算法本身）：把「无 user 行的回合归自己」这一处判据改回「数 user 行」⇒ AC1 红；还原恢复绿。若把 AC1 改成红在渲染层，则本 AC 不成立。
- [x] AC6 类型与静态检查：`npm run typecheck` 退出 0；改动文件 `npx oxlint` 0 告警，`architecture-ratchet.test.ts` 6 条仍绿。

## DoD

上线判据（不是「测试存在」）：在本会话的真实语料上重跑一次定位（临时探针，读完即删），对**无 `USER_INPUT` 行**的那个回合（`6c7d4f01…`）输出它的回合范围边界与它自己正文所在行，两者相等；同一探针对一个正常用户回合输出不变。再把定位改回「数 user 行」⇒ 前者不等（证据里贴两次读数）。`git diff` 只含 `turnEchoMembership.ts`（或调用它的 `useSessionStore.ts` 那一处）、判据文件、本任务文件。

## Evidence

**实现。** `turnEchoMembership.ts`：新增 `turnIdentityOfBlock()`（读 block key 的回合半段：agy 的 `agy-<session>-<turn>-<segment>`、Claude 的 `<message-id>:<segment>`，`#thought` 后缀先剥掉），与 `findServerTurnRangeFor()`：① 页内已有本回合 labelled 行 ⇒ 按 identity 取该段；② 本回合首次刷新、自身行尚未 labelled ⇒ 取「最后一个属于其它回合的 labelled 行」之后的所有行；③ 页内完全无 label ⇒ 回退旧的数 user 行。`serverRowsOfSameTurn` 改为经 `findServerTurnRangeFor`。`useSessionStore.ts`：`pruneRealtimeSupersededByServer` 在归属判定**之前**把本 store 已持有的 `blockKeyByRowId` 标签套到取回的页上（history 读从不带 blockKey），否则第二次刷新时上一个回合又变回「不可区分」。

**AC1（红态基线）** 新判据 `src/modules/chat/tests/turnEchoMembership.test.ts` 第一条：turn1 先流式+刷新（其历史行 `srv-turn1` 被打上 turn1 key），再让无 user 行的 turn2 以**逐字相同**正文流式，刷新带 `srv-turn2`。
- 改动前读数（原判据：数 user 行 + 首次匹配）：`got: srv-turn1[agy-2-1]="the reply bo"` —— turn2 的 blockKey 落到 **turn1 的行**（turn2 正文被算进上一个用户回合的范围）；断言 `the second turn's own persisted row must survive the refresh under its key` **红**（`srv-turn1` ≠ `srv-turn2`）。
- 改动后：`srv-turn2` 携带 `agy-2-1`、`srv-turn1` 保持 `agy-1-1`，每回合 1 条 ⇒ 绿。

**AC2（负向对照）** 同文件第二条：两个各带 user 行的相邻回合、正文逐字相同；改动前与改动后都断言 `srv-turn1` / `srv-turn2` 各携带自己的 turn key、各 1 条。改动前该腿绿（AC1 红那轮 2 passed 里含它），改动后仍绿。

**AC3（live / 混合 / 刷新）** 同文件第三条，取真实语料形状（两回合正文**不同**，以避开「相邻同文本折叠」这条另一机制）：`live=[PRIOR_BODY, BODY]`；mixed 的 turn2 key 落在 `srv-turn2` 且序列不变；reload 与 live `JSON.stringify` 逐字相同、各 1 条。

**AC4（既有契约）** `npx vitest run src/modules/chat/tests/turnRowGranularity.test.tsx src/modules/chat/tests/echoSeparatedByToolRow.test.tsx src/modules/chat/tests/adjacentEchoCollapse.test.tsx src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` → **4 files, 25 tests pass**（turnRowGranularity 3 / echoSeparatedByToolRow 11 / adjacentEchoCollapse 5 / agyThinkingBeforeBody 6）。续做轮连同 `workSegmentAnchorStability` + `turnEchoMembership` 复跑：**6 files, 32 tests pass**。

**AC5（反假臂）** 临时把 `serverRowsOfSameTurn` 改回「数 user 行 + 首次匹配」⇒ 新判据 **1 failed | 2 passed**，失败断言：`the second turn's own persisted row must survive the refresh under its key; got: srv-turn1[agy-1-1]`（turn2 的 key 无处落）。复原后 **3 passed**。红落在定位算法本身（store 状态：哪一行拿到 blockKey），不是渲染层。

**AC6（静态门）** `npm run typecheck`（frontend/server/scripts 三工程）exit 0；改动文件 `npx oxlint --config .oxlintrc.json` **0 告警**（含顺手修掉 `useSessionStore.ts` import 组内的空行告警，否则该文件永远带 1 条既有告警）；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → **6 pass / 0 fail**。

**DoD（真实语料探针，临时脚本用完即删）** 用产品 `normalizeAgyTranscriptRow` 归一化真实 `transcript_full.jsonl`（截到目标回合末尾 = 当时页），按 `steps.metadata` field 12 的 turn UUID 给「更早回合」的 assistant 正文行打 label（模拟 store 已携带的 blockKey），对无 user 行回合 `6c7d4f01…` 的正文（step 2741）调用 `findServerTurnRangeFor`：
- 修正后：`basis=after-previous-turn, range=[2462,2464), bodyIndex=2463`，slice=`[agy-thinking-2741@6c7d4f01, agy-assistant-2741@6c7d4f01]`，`rangeCoversOnlyTargetTurn=true`（正文 = range 末行，range 只含本回合两行）。
- 正常用户回合 `3f835638…`（step 2739）：`basis=after-previous-turn, range=[2405,2462), bodyIndex=2461`，`rangeCoversOnlyTargetTurn=true`，正文归属不变。
- 把定位改回「数 user 行」：`6c7d4f01` ⇒ `basis=user-ordinal, range=[2406,2464), rangeCoversOnlyTargetTurn=false`（range 从上一个用户回合的 user 行起，包含上一回合全部行）；同一正常用户回合 `3f835638` ⇒ `range=[2406,2462), bodyIndex=2461`，正文归属不变。两次读数即「前者不等、后者不变」。
- `git diff` = `turnEchoMembership.ts` + `useSessionStore.ts`（prune 那一处）+ 新判据文件 + 本任务文件；`turnRowGranularity.test.tsx` 未改。

**Residual（诚实边界）。** 定位边界依赖「更早回合的行已带 blockKey 标签」——该标签在**本标签页内流式落地**时由 store 写入。若标签页是在这些回合之后才打开（页面只经 history 读、从未流式过它们），仍回退旧的数 user 行路径，机制上无法从该页区分。本条修的是真实会话（标签页全程在线、`fa7c8f24…` 的 2/22 个无 user 行回合）的那条路径。

**回归修复（续做轮，2026-12-09，全量 suite 红 `workSegmentAnchorStability`）。** 上轮 `turnIdentityOfBlock` 把「没有 `<separator><digits>` 段半段」的键读成「自成回合」：opaque 块键（codex 的 `itemId`、用例里的 `block-<id>`）于是每行都是「另一个回合」，`serverRowsAfterPreviousKnownTurn` 把页末行当上一回合 ⇒ 返回空范围 ⇒ 连数 user 行的回退都不再可达，`workSegmentAnchorStability` 的「realtime duplicate of the reply must be folded away」红（实测 2 !== 1，可复现，非环境抖动）。修法：只有结构化 `<分隔符><数字>` 后缀才给出回合身份，否则 `null` 走回退；并在 `turnEchoMembership.test.ts` 加单元臂钉住该规则（`block-a1`/`item_0f3a91` ⇒ null、`agy-2-1`/`agy-2-1#thought` ⇒ `agy-2`、`msg_01ABC:3` ⇒ `msg_01ABC`），经 barrel `@/modules/chat-session` 导出（故 `index.ts` 进 Touches）。读数：`workSegmentAnchorStability` 4/4、`turnEchoMembership` 4/4、AC4 六文件合跑 32/32 绿。

该轴仍暗,理由: 本条只读既有 block key 的回合前缀并改一处定位判据（加 store 预贴标），未新增或移动模块/包边界，L_D 与 L_G 无变化可读。

## Touches

- tasks/gap-chat-turn-range-assumes-user-row.md (self-touch)
- src/modules/chat-session/utils/session/turnEchoMembership.ts
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/index.ts
- src/modules/chat/tests/turnRowGranularity.test.tsx
- src/modules/chat/tests/turnEchoMembership.test.ts (new)

## Notes

不改分段粒度（一条 live 行装多少段落）——那是已 done 的 `gap-agy-acp-turn-row-granularity-mismatch`；本条只改「这段属于哪个回合」。两条的判据文件可能落在同一个 `turnRowGranularity.test.tsx` 旁，因此新用例另起 `turnEchoMembership.test.ts`，让两套契约各自可红。

不把「user 行」从界面上拿掉：本条不动渲染，只动定位。若后续真要把 system-message 行也当一种可见回合头显示，那是另一个任务（本条 AC1 只要求定位正确，不要求它在 UI 上看起来像一个回合头）。

语料库位置（供复核，不需进 Touches）：`~/.gemini/antigravity-cli/brain/fa7c8f24-31e8-400f-9bce-2619a73e63f6/.system_generated/logs/transcript_full.jsonl` 是 22 组 / 3015 步那份读数来源；`steps.metadata` 第 12 字段是回合 UUID，type 14/101 是回合边界。

## Blocker

**2026-12-09T06:53:35.634Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/workSegmentAnchorStability.test.ts: AssertionError [ERR_ASSERTION]: the realtime duplicate of the reply must be folded away [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/workSegmentAnchorStability.test.ts,src/modules/chat/tests/workSegmentAnchorStability.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：9a3a3e0d-cec6-4c77-a62c-14955c4abfd8
