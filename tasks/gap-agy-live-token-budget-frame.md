---
id: gap-agy-live-token-budget-frame
title: agy 实时上下文占用没接到 composer chip：usage_update 只归一成零消费者的 status:'usage'，需按选项 A
  追加 token_budget 形状（复用 msg.text==='token_budget' 通道），并丢弃 used===0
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

`docs/proposals/agy-token-usage-surface-2026-12.md` P1 D4 已裁定**选项 A**：把 ACP 的 `usage_update` 归一到既有的 `token_budget` 形状，复用 `msg.text === 'token_budget'` 客户端通道，不新增客户端词表。本条只做 D4 的实时链，不做 P0-1 / P0-2 / D3（那是 `/token-usage` 端点的历史读取，机制不同）。

现状：`normalizeAgyAcpUpdate`（`server/modules/providers/list/agy/acp/agy-acp-normalize.ts:231-241`）把 `usage_update` 归一成 `{kind:'status', status:'usage', tokens: used, context:{used,size}}`。这条 `status:'usage'` 帧在客户端**零消费者**（`grep -rn "status === 'usage'" src` 无结果），所以 agy 会话的 composer chip 打不开：实测 `docs/evidence/agy-token-usage/observe.json` 里 chip 读数是 `615 tokens`（`615 tokens used`），来自 `/token-usage` 的桩（`agy.provider.ts:40-49` 的 `unsupported: true` + 全零），而不是任何实时帧。

目标形状照抄 `buildTokenBudget`（`server/modules/providers/list/claude/claude-runtime.provider.ts:1248-1270`）：`{used, total, inputTokens, outputTokens, breakdown:{input,output}}`，`used = inputTokens + outputTokens`（input 已折入 cache），`total = resolveContextWindow(profileContextWindow)`。agy 的映射是 `{used, total: size}` → 该形状，**不新增字段名**。`TokenUsageSummary`（`src/modules/chat-composer/composer/TokenUsageSummary.tsx:103-118`）已经优先读 `contextOccupancy.used`，所以 chip 侧零改动。

两条实测约束（`docs/evidence/agy-token-usage/`，08 号日志）：
1. **`used === 0` 只在会话首轮出现一次**，在 `session/prompt` 之后 +5ms、任何 `agent_message_chunk` 之前；第 2、3 轮不发；`session/load` 直接发真实占用（`used=12136`）。规则：**在归一化层无条件丢弃 `used === 0`**，不靠前端去重。
2. `used` 语义 = `inputTokens + cachedReadTokens + outputTokens` = `result.usage.totalTokens`（五次逐轮对齐，无例外）。所以 `tokenBudget.used` 必须等于同轮 `session/prompt` 结果的 `usage.totalTokens`。

保留现有 `status:'usage'` 帧同时输出（M2 的对外形状，`agy-resident-acp.test.ts:411-414` 断言它存在），本条只**追加**一条 `token_budget` 帧；两条帧同源同轮，避免动既有契约。

## AC

- [x] `server/modules/providers/tests/agy-resident-acp.test.ts` 现有 `frame.status === 'usage'` 断言保留不删，并新增：同一帧集合里存在 `kind === 'status' && text === 'token_budget'` 的帧。
- [x] 新增断言：`used === 0` 的 `usage_update` **不产生任何** `token_budget` 帧（在归一化层断言：`normalizeAgyAcpUpdate({sessionUpdate:'usage_update', used:0, size:1048576}, opts).filter(m => m.text === 'token_budget')` 长度为 0，**且** `status:'usage'` 帧仍为 1 条）。此条不得靠客户端去重实现。
- [x] 新增断言：`used > 0` 时 `tokenBudget.used` 等于同轮 `session/prompt` 结果的 `usage.totalTokens`，`tokenBudget.total` 等于该帧的 `size`，`tokenBudget.breakdown.input + breakdown.output === tokenBudget.used`。用 `08-acp-zeroframe-timing.jsonl` 的 11288 / 12068 / 12132 三组实测值表驱动，任一不符即失败。
- [x] 新增断言：`usage_update` 只有 `used` 没有 `size` 时，`tokenBudget.total` 退回 `resolveContextWindow()`（`160000`）且不编造百分之百占用率——即 `total` 存在而 `used/total` 不写成 1。
- [x] `src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` 加 agy 一例：非当前会话的 `token_budget` 不覆盖当前会话的 chip（沿用现有两个用例的形状，provider 改成 `agy`）。
- [x] `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=2 server/modules/providers/tests/agy-resident-acp.test.ts server/modules/providers/tests/agy-contract.test.ts server/modules/providers/tests/agy-acp-thinking-block.test.ts` exit 0，`npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` exit 0，`npm run typecheck` exit 0。
- [ ] 在运行中的页面上跑一轮 agy 会话，chip 从历史值切到 ~12K–49K 区间且不闪 0，截图存 `tmp/` 并贴进 Evidence；该行只能由人 yale 写入（待外部）

## DoD

在一次真实的 `agy acp` 会话里跑完三轮（`08-acp-zeroframe-timing.jsonl` 的重放形态）：WebSocket 上依次出现 `token_budget` 帧 3 条，首轮那条 `used:0` 不出现；第三条的 `used` 与最后一轮 `session/prompt` 结果的 `usage.totalTokens` 逐位相等；同一连接的 `total` 全为 `200000`。真实 `agy acp` 而非 fake transport 的日志入 `docs/evidence/`。仅「归一化函数单测绿」不算达成。

## Touches

- tasks/gap-agy-live-token-budget-frame.md
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
- docs/evidence/agy-token-usage/README.md

## Evidence

（落地回填，2026-12-10 22:25）

- 归一化层：`usage_update` 先产出原 `status:'usage'` 帧（形状未动）；`used !== 0` 时再**追加**一条 `kind:'status', text:'token_budget'` 帧；`used === 0` 只保留原帧、不产生预算帧。映射 `{used, size}` → `{used, total: size ?? resolveContextWindow(), inputTokens: used, outputTokens: 0, breakdown:{input: used, output: 0}}`（帧只带总量，不编造拆分）。
- 表驱动（源 `docs/evidence/agy-token-usage/08-acp-zeroframe-timing.jsonl`，测试运行时直接读该文件）：11288 / 12068 / 12132 三轮——帧 `used` == 同轮 `result.usage.totalTokens`，`tokenBudget.total` == 帧 `size` 200000，`breakdown.input + breakdown.output == tokenBudget.used`；缺 `size` 时 `total == 160000` 且 `used/total != 1`。
- 套件读数：AC 指定的三个文件 tests 29 / pass 29 / fail 0；旁证 `server/modules/providers/tests/agy-*.test.ts` 25 个文件 tests 160 / pass 160 / fail 0；`npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` 5 passed（含新增 agy 两例）；`npm run typecheck` exit 0。
- 真实三轮 WS：**本轮未取得（DoD 不写成已达成）**。2026-12-10 22:24 用真实 `agy acp`（1.5.28，`probe2.mjs`，`PROBE_CWD=/tmp`）重放：三轮 `session/prompt` 全部返回 `⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 81h0m26s.`，`result.usage = null`，没有任何 `used>0` 的 `usage_update`。同次 `session/new` 只 advertise 四个 `gemini-4-hydrogen-*` id，`set_model v4.1flash` 回 `-32602 Unknown model ID`，与 08 日志当时的 21 模型目录（含 gateway 路由的 `qwen3.8-omni-flash` / `v4.1flash`）不一致。因此 DoD 要求的「同一连接 total 全为 200000」在本机当前状态下不可复现；WS 帧序列与页面 chip 两段留待 yale 在配额恢复后实测（对应 AC 第 7 行，待外部）。
- 详细落地读数已写入 `docs/evidence/agy-token-usage/README.md` §五。
- 该轴仍暗,理由:本条只改 agy ACP 归一化帧与相关测试，未改变模块/依赖图读数，故无 L_D/L_G 实测可记。
