---
id: gap-agy-live-token-budget-frame
title: agy 实时上下文占用没接到 composer chip：usage_update 只归一成零消费者的 status:'usage'，需按选项 A
  追加 token_budget 形状（复用 msg.text==='token_budget' 通道），并丢弃 used===0
status: todo
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

`docs/proposals/agy-token-usage-surface-2026-12.md` P1 D4 已裁定**选项 A**：把 ACP 的 `usage_update` 归一到既有的 `token_budget` 形状，复用 `msg.text === 'token_budget'` 客户端通道，不新增客户端词表。本条只做 D4 的实时链，不做 P0-1 / P0-2 / D3（那是 `/token-usage` 端点的历史读取，机制不同）。

现状：`normalizeAgyAcpUpdate`（`server/modules/providers/list/agy/acp/agy-acp-normalize.ts:231-241`）把 `usage_update` 归一成 `{kind:'status', status:'usage', tokens: used, context:{used,size}}`。这条 `status:'usage'` 帧在客户端**零消费者**（`grep -rn "status === 'usage'" src` 无结果），所以 agy 会话的 composer chip 打不开：实测 `docs/evidence/agy-token-usage/observe.json` 里 chip 读数是 `615 tokens`（`615 tokens used`），来自 `/token-usage` 的桩（`agy.provider.ts:40-49` 的 `unsupported: true` + 全零），而不是任何实时帧。

目标形状照抄 `buildTokenBudget`（`server/modules/providers/list/claude/claude-runtime.provider.ts:1248-1270`）：`{used, total, inputTokens, outputTokens, breakdown:{input,output}}`，`used = inputTokens + outputTokens`（input 已折入 cache），`total = resolveContextWindow(profileContextWindow)`。agy 的映射是 `{used, total: size}` → 该形状，**不新增字段名**。`TokenUsageSummary`（`src/modules/chat-composer/composer/TokenUsageSummary.tsx:103-118`）已经优先读 `contextOccupancy.used`，所以 chip 侧零改动。

两条实测约束（`docs/evidence/agy-token-usage/`，08 号日志）：
1. **`used === 0` 只在会话首轮出现一次**，在 `session/prompt` 之后 +5ms、任何 `agent_message_chunk` 之前；第 2、3 轮不发；`session/load` 直接发真实占用（`used=12136`）。规则：**在归一化层无条件丢弃 `used === 0`**，不靠前端去重。
2. `used` 语义 = `inputTokens + cachedReadTokens + outputTokens` = `result.usage.totalTokens`（五次逐轮对齐，无例外）。所以 `tokenBudget.used` 必须等于同轮 `session/prompt` 结果的 `usage.totalTokens`。

保留现有 `status:'usage'` 帧同时输出（M2 的对外形状，`agy-resident-acp.test.ts:411-414` 断言它存在），本条只**追加**一条 `token_budget` 帧；两条帧同源同轮，避免动既有契约。

## AC

- [ ] `server/modules/providers/tests/agy-resident-acp.test.ts` 现有 `frame.status === 'usage'` 断言保留不删，并新增：同一帧集合里存在 `kind === 'status' && text === 'token_budget'` 的帧。
- [ ] 新增断言：`usage_update.used === 0` 的输入 **不产生任何** `token_budget` 帧（在归一化层断言：`normalizeAgyAcpUpdate({sessionUpdate:'usage_update', used:0, size:1048576}, opts).filter(m => m.text === 'token_budget')` 长度为 0，**且** `status:'usage'` 帧仍为 1 条）。此条不得靠客户端去重实现。
- [ ] 新增断言：`used > 0` 的帧，其 `tokenBudget.used` 等于同轮 `session/prompt` 结果 `usage.totalTokens`；`tokenBudget.total` 等于该帧的 `size`；`tokenBudget.breakdown.input + breakdown.output === tokenBudget.used`。用 `08-acp-zeroframe-timing.jsonl` 的三组实测值（11288 / 12068 / 12132）作表驱动输入，任一不符即失败。
- [ ] 新增断言：`size` 缺失（`usage_update` 只有 `used`）时，`tokenBudget.total` 退回 `resolveContextWindow()` 且 `contextOccupancy` 式的占用率**不**被编造——即 `total` 存在而 `used/total` 不写成 100%。
- [ ] `src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` 加 agy 一例：非当前会话的 `token_budget` 不覆盖当前会话的 chip（沿用现有两个用例的形状，provider 改成 `agy`）。
- [ ] `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=2 server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-contract.test.ts server/modules/providers/tests/agy-acp-thinking-block.test.ts` exit 0；`npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` exit 0；`npm run typecheck` exit 0。
- [ ] （待外部）真实页面验证需等 P1 的 chip 链路完成后、由人在运行中的页面上跑一轮 agy 会话并截图存 `tmp/`，确认 chip 从历史值切到 ~12K–49K 区间且不闪 0；本条执行者不得代写。

## DoD

在一次真实的 `agy acp` 会话里跑完三轮（`docs/evidence/agy-token-usage/08-acp-zeroframe-timing.jsonl` 的重放形态）：WebSocket 上依次出现 `token_budget` 帧 3 条（首轮那条 `used:0` 不出现），第三条的 `used` 与最后一轮 `session/prompt` 结果的 `usage.totalTokens` 逐位相等；同一连接的 `total` 全为 `200000`。真实 `agy acp` 而非 fake transport 的日志入 `docs/evidence/`。仅“归一化函数单测绿”不算达成。

## Touches

- tasks/gap-agy-live-token-budget-frame.md
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
- docs/evidence/agy-token-usage/README.md

## Evidence

（落地时回填：`usage_update` → `token_budget` 的帧级读数、08 号日志三组表驱动断言输出、真实三轮的 WS 帧序列。）
