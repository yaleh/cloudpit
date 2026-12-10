---
id: codebuddy-live-token-budget-and-usage
title: codebuddy 实时 token_budget + 历史 token usage 读面
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-image-prompt-blocks
---
## Proposal

现状：CodeBuddy ACP 会发 `usage_update {used, size, _meta["codebuddy.ai/usageByCategory"]}`；归一化器把它变成 `{kind:'status', status:'usage', tokens, context:{used,size}}`（`server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts:287-296`），但客户端对 `status === 'usage'` 零消费者，composer chip 不会更新。`CodebuddyProvider` 的 `tokenUsage` facet 又是硬编码 `unsupported: true`（`server/modules/providers/list/codebuddy/codebuddy.provider.ts:55-63,133`），尽管能力表写着 `supportsTokenUsage: true`（`provider-capabilities.service.ts:348`）且 transcript 有 `model-usage` / `context-usage` 行（proposal §4.2）。

这跟 agy 修复前的机制一样；agy 已按“选项 A”落下 `token_budget` 通道（`gap-agy-live-token-budget-frame`）：复用 `useChatRealtimeHandlers.ts:692` 的 `msg.text === 'token_budget'`，不新增客户端词表。本任务把 codebuddy 的实时与历史两条 usage 链都补上：

- 实时：`usage_update` 先保留旧 `status:'usage'`，`used===0` 不生成预算帧，`used>0` 追加 `token_budget`（`used/total/inputTokens/outputTokens/breakdown`）。
- 历史：实现 `IProviderTokenUsage.readSessionUsage()`，用 `readTextFileTail` 汇总 `model-usage` 的 `providerData.usage`，用最后一条 `context-usage` 的 `contextTokens` / `usageByCategory` 填 `contextOccupancy`；没有快照时保持 absent/unsupported，不伪造 0。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m1-read-facets`（done）不同：M1 只声明 `supportsTokenUsage:true` 并留 `unsupported` 桩；本条实现读面。
- 与 `gap-agy-live-token-budget-frame`（done）同机制但不同 provider；agy 的 `used=0` 丢弃、`token_budget` 形状与 chip 通道可直接复用，不复制 agy 的 profile/gateway 逻辑。
- 与 `codebuddy-resident-apply-selection` 不同：那条管 model/mode 应用；本条管 usage 读数。

## AC

- [ ] 归一化臂：`usage_update {used:0,size:960000}` 不产生任何 `text==='token_budget'` 帧，但旧 `status:'usage'` 仍恰有 1 条；`used:58344,size:960000` 产生恰 1 条 `token_budget`，其 `used===58344`、`total===960000`、`breakdown.input + breakdown.output === used`。
- [ ] 缺 `size` 臂：只有 `used` 时 `total` 退回该模型的 context window（codebuddy 的 `_meta.maxInputTokens`，没有记录时用 960000），且 `used/total` 不被写成 1；断言 `total` 存在而占用率不是伪造的 100%。
- [ ] 多轮臂：同一会话连续 3 轮 `usage_update`，每轮 `used` 递增；断言每轮恰好一条 `token_budget`，`used ===` 该轮帧的 `used`，不是拿 session 累计值冒充本轮。
- [ ] 历史 usage 臂：用已提交的 transcript fixture（至少 2 条 `model-usage` + 1 条 `context-usage`）调 `readSessionUsage()`，断言 `sessionSpend.inputTokens/outputTokens` 等于 fixture 逐行求和，`contextOccupancy.used/total` 等于最后一条 `context-usage`；没有 usage 行时返回 absent/unsupported，而不是全 0 的“已花费 0”。
- [ ] 路由/服务臂：`/token-usage`（或现有 sessions usage 路由）对 codebuddy 返回上述读数；`supportsTokenUsage:true` 与实际非 unsupported 一致。
- [ ] 前端臂：`token_budget` 帧更新 composer chip；非当前会话的帧不覆盖当前会话 chip（沿用 `src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` 的形状，加 codebuddy 一例）。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-token-usage.test.ts server/modules/providers/tests/codebuddy-resident-acp.test.ts` exit 0；`npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：停止追加 `token_budget`，前端 chip 用例与 AC1 必须红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0 + 真实 app：连续跑 2–3 轮，WebSocket 上出现 `token_budget` 帧，首轮 `used:0` 不出现；最后一帧的 `used` 与 transcript 的 `model-usage`/`context-usage` 读数对齐；页面 composer chip 显示非零占用且不闪 0；`/token-usage` 返回的 session totals 与 transcript 逐行求和一致。把原始 WS 帧、transcript 行、页面截图贴进 Evidence。仅 fake 绿、页面 chip 仍为 0 不算达成。

## Touches

- tasks/codebuddy-live-token-budget-and-usage.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/codebuddy-token-usage.provider.ts (new)
- server/modules/providers/list/codebuddy/sessions/codebuddy-sessions.ts
- server/modules/providers/tests/codebuddy-token-usage.test.ts (new)
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/fixtures/codebuddy-transcript-rows.jsonl
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
