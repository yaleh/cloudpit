---
id: gap-agy-acp-thought-rows-one-per-chunk
title: agy 一回合的思考被切成 N 块（每块一个「Thought for a few seconds」+
  MD）：agent_thought_chunk 一帧一行、且不带 stream key，须按思考专用 key 归约成一行并改写
  agy-acp-thinking-block.test.ts 的「一帧一行」契约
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

**缺陷。** agy（ACP）一个回合里的思考被**切成 N 块**显示：每块都有自己的 `Thought for a few seconds` 标签和 `MD` 徽标，读起来像同一段思考重复了几遍。截图样本（用户提供，2026-12-09）：

```
Thought for a few seconds   All           MD
Thought for a few seconds   three tasks landed with real deliverables. Let          MD
Thought for a few seconds   three tasks landed with real deliverables. Let          MD
Thought for a few seconds   me verify the actual quality: run the tests, check ...  MD
Thought for a few seconds   me check in parallel.                                  MD
```

**碎片不在数据层，也不在渲染层，而在归一化层。** 三条实测排除了前两个假设：

1. **落盘数据干净。** 扫本会话的 `transcript_full.jsonl`（2 803 行、978 条带 `thinking` 的 `PLANNER_RESPONSE`）：长度 p10/p50/p90 = 129 / 839 / 4 058，最短 23 字符；同一回合内**相邻思考的精确重复 0 对、前缀关系 0 对、≥12 字符的重叠 0 对、后一条包含前一条 0 对**。即落盘的是整段思考，没有被切开、没有重复写入。
2. **渲染端一行一标签。** `src/modules/chat/transcript/MessageComponent.tsx:619-633` 的 thinking 分支每次渲染一个 `<Reasoning>`，**不传 `isStreaming` 也不传 `duration`**（全仓 grep 两个 prop 在该文件里一次都没出现）。于是 `src/modules/chat/transcript/Reasoning.tsx:134-143` 永远走 `duration === undefined` 那条分支：

   ```tsx
   if (duration === undefined) {
     return <p>Thought for a few seconds</p>;
   }
   ```

   「a few seconds」不是读数，是拿不到时长时的兜底文案；紧跟的 `MD` 是 `ReasoningContent` 内嵌的 `MessageCopyControl`（`MessageComponent.tsx:627-629` → `src/modules/chat/transcript/MessageCopyControl.tsx:99-101`）。**两者只存在于 thinking 分支 ⇒ 屏幕上「标签+MD」的组数 = thinking 行数**，可直接当计数器用（AC 与 DoD 都靠这条读数）。
3. **归一化层一帧一行。** `server/modules/providers/list/agy/acp/agy-acp-normalize.ts:114-131`：

   ```ts
   if (kind === 'agent_thought_chunk') {
     const text = readContentText(update.content);
     if (!text) return [];
     // Deliberately key-less: ... Thoughts are one-shot rows; only
     // the text stream may hold the key.
     return [createNormalizedMessage({ ...base, kind: 'thinking', role: 'assistant', content: text })];
   }
   ```

   直接调用生产函数实测（5 个真实碎片文本喂入，`blockKey: 'agy-s1-3'`）：

   ```
   frames in: 5
   rows out : 5 kinds: thinking,thinking,thinking,thinking,thinking
   blockKeys: [null,null,null,null,null]
   contents equal to frames?  true
   MERGED? NO — one row per frame
   ```

   对照同文件 `stream_delta` 分支（L105-111）：正文**带** `blockKey`，`useSessionStore.updateStreaming`（`src/modules/chat-session/hooks/useSessionStore.ts:1702-1760`）按 key 找到同一行**覆写成累计文本**，所以正文无论多少帧都是一行。思考走 `appendRealtime` 的通用追加路径（同文件 `:1618-1655`；其中「settle in place」分支只认 `kind === 'text'`），**没有任何归约路径**。这就是碎片的唯一来源。

**为什么刷新后碎片还在（第二重症状）。** `ce6f8ee9f`（2026-12-09 07:36）加了「历史拥有这条思考就让 live 行退场」的规则，判据在 `src/modules/chat-session/utils/session/turnEchoMembership.ts:149-165`：

```ts
serverMessage.kind === 'thinking' && (serverMessage.content || '').trim() === thought
```

**严格全文相等**。而 `transcript_full.jsonl` 的一个 step 只记**整段** `thinking`（`server/modules/providers/list/agy/sessions/agy-transcript-format.ts:96-118`）。碎片（`All` / `three tasks…Let`）永远不等于整段 ⇒ 刷新后碎片**不退役**、整段又**再画一块**。实测粒度差：本会话 16 个回合共 978 条整段思考，单回合最多 144 条（T13），长度中位 839、最大 4 111 —— 整段与帧不是同一粒度，这条判据结构上不可能命中。

顺带说明：**这不是 `ce6f8ee9f` 引入的**。该提交之前 thinking 行同样一帧一行（`appendRealtime` 的 settle 分支当时也只认 `text`）。`ce6f8ee9f` 修的是另外两个缺陷——reload/live 画出不同的行、以及 live thinking 行误带正文 `blockKey` 导致**整段回答正文被丢**——并为此**删掉了思考行上的 key**。这个取舍是有记录的、方向正确的；但它让「将来按 key 把思考归约成一行」这条路彻底断了。所以本条要做的，是把「思考专用 key + 归约」这条被放弃的路补回来，**同时不复活正文丢失**。

**生产环境已经是修复后的行为。** 线上 `dist-server/build-info.json` 为 `787d1c36e`，`git merge-base --is-ancestor ce6f8ee9f 787d1c36e` 成立 ⇒ 用户现在看到的碎片正是 `ce6f8ee9f` 之后的行为，不是旧构建。`systemctl --user is-active claudecodeui-server` = active。

**测试为什么没拦住（必须在实现里一并改）。**

- `server/modules/providers/tests/agy-acp-thinking-block.test.ts:41` 把碎片化**写成了契约**：

  ```ts
  assert.equal(thought.length, 1);   // 「一个 agent_thought_chunk 帧 → 恰好一行」
  ```

  该文件头部的 WHY-THIS-FILE-EXISTS 段落也是按「一帧一行」写的。**本条必须改写这条契约**（见 AC1），否则机制修完这条测试仍然绿着、或者反过来挡住修复——两者都不可接受。

- `src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` 的「只画一块」用例（L146-180）里，live 行与历史行用的是**同一个 `THOUGHT` 常量文本**，前提已经把碎片场景排除，所以它一直是绿的。

**修复方向（供实现参考，不是硬性约束）。** 给思考一条**独立于正文块**的 key（例如 `<turnBlockKey>#thought`，或一个 turn-scoped 的 thought id），让思考帧也能走「按 key 找行 → 覆写成累计文本」这条路；正文那块 key 必须保持不被思考占用（`ce6f8ee9f` 的回归防线）。合并之后，退场判据的严格相等大概率**自然成立**（一条合并行的文本正好等于该 step 的整段 `thinking`）——但这是假设，必须由 AC3 的用例证明，不能假定。若实现改用包含/前缀判据，就必须同时给出「两个回合文本相同仍画两块」的反例。

**明确不做（防止范围蔓延）。**

- ⛔ 不改 `Reasoning.tsx` 的标签文案，不给 thinking 行补 `duration` / `isStreaming`。「a few seconds」是兜底文案这件事单独成立，但它不是本条的症状，混进来会把 `src/modules/chat/tests/reasoningCollapsedSpacing.test.tsx`（已钉住 20px 标签 / 36px 行）一起拖下水。
- ⛔ 不动 `dedupeAdjacentAssistantEchoes`（`useSessionStore.ts:398-437`）对 text/stream_delta 的折叠规则。它**本来就不参与** thinking，本条靠归约而不是靠去重解决；把 thinking 塞进去会掩盖「同一回合的两个不同思考」。
- ⛔ 不改 `workSegments.ts` 的合并规则（思考行本来就与工具行同处一个 work segment；碎片问题在 segment 内部）。
- ⛔ 不为换绿删断言、加 retries、把判据降级成「grep 到某个 key 字符串」。
- ⛔ AC 不得使用裸 `bash scripts/test.sh`（用 `--for-task` 收窄版或单文件命令）。

<!-- dedup-ref -->
**去重与合并判断。** 同机制检索：`tasks/` 下无任何 open（`todo`/`ready`/`needs-human`）任务声明本条涉及的文件（逐个文件 `grep -lF` + `^status:` 过滤，全部空结果）。相关但机制不同的既有任务，**都不是本条前提**：[[gap-chat-unviewed-session-raw-delta-fragments]]（done，非当前会话的 `stream_delta` 原始帧逐 token 落行）、[[gap-chat-stream-block-join-by-key]]（done，首段文本渲染两次，按 `blockKey` 一块一实体归约）、[[gap-chat-dedupe-missing-text-to-stream-delta-adjacency]]（done，`dedupeAdjacentAssistantEchoes` 缺 text→stream_delta 邻接）、[[gap-reasoning-collapsed-content-retains-top-margin]]（done，收起态 16px 死 margin）——四条全部只涉及 `stream_delta`/间距，**没有一条动 thinking 行的粒度**。合并判断：**separate**，无 merge 候选（无 open 任务触碰同文件）。

## AC

- [ ] **AC1（服务端契约改写：一帧一行 → 同一回合可折叠成一行）** 改写 `server/modules/providers/tests/agy-acp-thinking-block.test.ts`：删除 `assert.equal(thought.length, 1)` 这条「一帧一行」契约，改为断言**同一回合连续 5 个 `agent_thought_chunk` 帧产出的行带同一个非空 stream key**，且该 key ≠ 正文的 `BLOCK_KEY`；文件头 WHY-THIS-FILE-EXISTS 段落同步改写（说明旧契约已被本条推翻，并保留「思考不得占用正文 key」这条不变式）。判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-acp-thinking-block.test.ts` **退出码 0**；`grep -c "assert.equal(thought.length, 1)" server/modules/providers/tests/agy-acp-thinking-block.test.ts` = **0**；该文件内 `agent_thought_chunk` 用例数 ≥ **2**。
- [ ] **AC2（store 层：N 帧 → 一行，文本为各帧按序拼接）** 在 `src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` 追加用例（复用其 `freshStore` 夹具）：对同一回合连续投递 5 条 live thinking 行（文本取上面那段被切碎的英文 5 片段），断言 `rows.filter(r => r.kind === 'thinking').length === 1`，且该行 `content` **逐字等于** 5 段按序拼接。判据：`npx vitest run src/modules/chat/tests/agyThinkingBeforeBody.test.tsx` **退出码 0**，且新增用例名在输出里可见。
- [ ] **AC3（退场：碎片 live 行 + 整段历史行 → 刷新后仍是 1 行）** 同一文件新增用例：先投递 5 条碎片 live thinking 行，再让 `sessionMessages` 返回该回合的整段 thinking 行（内容 = 5 段拼接），`fetchFromServer` 之后 thinking 行数 = **1**（修前为 2：碎片不退役 + 整段再画）。若实现把退场判据放宽成包含/前缀，**必须**在同一文件补一条反例：两个回合文本相同，仍画两块。判据同 AC2 的命令，退出码 0。
- [ ] **AC4（反假三臂，各自独立反红，不许被同一处红掩盖）** 分别打三个假实现、各自跑 AC2/AC3 并贴出红/绿读数：(a) 归一化回退成「一帧一行、无共享 key」⇒ AC2 行数断言红、AC3 红；(b) 合并时让思考也挂上正文 `blockKey` ⇒ **正文丢失回归臂**红（即 AC1 文件里「the two chunks of one turn never share a block key」那条）；(c) 合并写成「只保留最后一帧」(`content = text`) ⇒ 拼接断言红而**行数断言仍绿**。三臂跑完后 `git diff -- server/ src/` 无输出，用例复绿。贴出三次运行的实际输出与退出码。
- [ ] **AC5（既有不回归）** `npx vitest run src/modules/chat/tests/reasoningCollapsedSpacing.test.tsx` 退出码 0（标签仍 20px、收起态不白占 16px）；`npm run typecheck` 退出码 0；`npm run lint` 退出码 0（0 error）。
- [ ] **AC6（真实页面 + 场景运行器，AGENTS.md 的 UI 两条）** ① 把 `server/modules/providers/tests/fixtures/fake-agy.mjs` 的 `FAKE_AGY_THINK` 分支扩成连续 **N ≥ 5** 帧（当前只发 1 帧），在**真实运行的**页面上跑一个该 host 的回合，用 MCP 浏览器实测并截图存 `tmp/`：该回合内 `Thought for a few seconds` 标签数 = **1**（修前 = N），并同时贴出该块的展开内容与该回合 `transcript_full.jsonl` 中同 step 的 `thinking` 逐字一致的读数。② 跑 `node scripts/ui-scenario.mjs <scenario.json>`（有可用场景则用既有场景，否则本条新建一个覆盖「一回合 N 个思考帧」的场景）并贴出 JSON 报告与检查点截图。
- [ ] **AC7（改动范围）** `git diff develop --name-only` 的全部改动都落在 `## Touches` 内。

## DoD

真实落地判据，不是「测试绿了」：

1. **一个真实回合只画一块思考，流式期间与刷新之后都是。** 在真实运行的 app（`:3001`，`dist` 为本条构建）里，对一个回合流式输出期间读一次、整页刷新后再读一次，两次读数都是「该回合 thinking 行数 = 1 / `Thought for a few seconds` 标签数 = 1」，且块内文本与该 step 在 `transcript_full.jsonl` 里的 `thinking` **逐字一致**。⛔ 只验流式、不验刷新不算落地（第二重症状正是刷新后双份）。
2. **正文没有被吞。** 同一回合的助手正文完整流出（`ce6f8ee9f` 修的回归不复活）：正文行数 ≥ 1、内容以该回合最终回答的开头结尾都对得上。⛔ 只断言「思考变一块」而不断言正文，等于用 `ce6f8ee9f` 的缺陷换本条的症状。
3. **两个不同的思考仍是两块。** 同一回合里两个语义不同的思考（例如工具调用前后各一段）合并后仍是 2 块，不被本条错误归约成 1 块——贴出该读法。
4. **截图与报告。** AC6 的两份产物（`tmp/` 截图、场景运行器 JSON 报告 + 检查点截图）贴进 Evidence；⛔ 缺任一份不算落地。

## Touches

- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/tests/agy-acp-thinking-block.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat-session/hooks/useSessionStore.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat-session/utils/session/turnEchoMembership.ts
- src/modules/chat/tests/agyThinkingBeforeBody.test.tsx
- tasks/gap-agy-acp-thought-rows-one-per-chunk.md
