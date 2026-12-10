---
id: agy-historical-token-usage
title: agy 历史 token usage 从桩改为真实读取：聚合 PLANNER_RESPONSE 的
  sessionSpend/contextOccupancy/lastRequest/observedAt，capability 改 true，/cost 与
  chip 有数值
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

现状：agy 的 live token budget 已经落地（`gap-agy-live-token-budget-frame`），但历史读面仍是桩：

- `server/modules/providers/list/agy/agy.provider.ts:39-50` 的 `agyTokenUsage.readSessionUsage()` 固定返回 `unsupported:true`、全零；
- `provider-capabilities.service.ts:474` `supportsTokenUsage:false`；
- `agy-transcript-reader.ts` 只保留最后一步的 `input/output/cacheRead`（`:189-195`），没有 `sessionSpend` / `contextOccupancy` / `lastRequest` / `observedAt`；
- 现场页面：agy 会话 `/cost` 没有任何 token 数值，重新打开历史会话也没有 chip（截图 `tmp/agy-review/agy-session-cost-panel-provider-claude.png`，provider 归因问题由 `agy-command-provider-attribution` 单独修）。

`docs/proposals/agy-token-usage-surface-2026-12.md` 的 P0-2/D3 已给出完整口径：对 transcript 的 `PLANNER_RESPONSE` 聚合，而不是只取最后一行：

- `sessionSpend = { inputTokens: Σ(input+cache_read), outputTokens: Σoutput }`；
- `lastRequest = { inputTokens: 末步(input+cache), outputTokens: 末步 output, cacheReadTokens: 末步 cache }`；
- `contextOccupancy = { used: 末步(input+cache+output), total: 该 step 的模型窗口 }`；
- `observedAt = 末步 created_at`；
- 保留 legacy `used/inputTokens/outputTokens/breakdown`，值取最新请求；
- 跳过 usage 全零的 step（中断/报错行），避免把计数器归零；
- 窗口不能写常量：`v4.1flash`/`v4pro`/`gpt-6-sol` 是 200,000，`gemini-4-hydrogen`/`gemini-4-neon` 是 1,048,576；优先 `usage_update.size`，其次模型目录窗口，最后 `resolveContextWindow()` 的 160,000。

<!-- dedup-ref -->
- 与 `gap-agy-live-token-budget-frame`（done）不同：那条只做实时 `token_budget` 帧；本条做 `/token-usage` 历史读取与 recompute。
- 与 `agy-command-provider-attribution` 不同：那条修 provider 标签；本条让面板有数值。
- 与 `codebuddy-live-token-budget-and-usage` 同机制但不同 provider；agy 的 transcript 是 `PLANNER_RESPONSE` 行，不是 ACP 帧。

## AC

- [x] 新增 `AgyTokenUsageProvider`（建议 `server/modules/providers/list/agy/agy-token-usage.provider.ts`），`readSessionUsage()` 用 `readTextFileTail` / 现有流式 reader 读取 `jsonl_path`，不整文件二次读取；`agy.provider.ts` 的 `tokenUsage` 改为该实现。
- [x] 表驱动 fixture 臂：以 `server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl` 或新增 sample（≥2 个 `PLANNER_RESPONSE`）断言 `sessionSpend.inputTokens` 等于逐行 `input+cache_read` 求和、`outputTokens` 等于逐行 output 求和、`lastRequest` 等于最后一步、`contextOccupancy.used` 等于最后一步 `input+cache+output`。
- [x] 窗口臂：fixture / 模型目录给出 `total=200000` 时 `contextOccupancy.total===200000`；`gemini-4-hydrogen` 给 1,048,576；无窗口信息时回退 160,000，且 `used/total` 不写成 1。
- [x] 全零 step 臂：最后一个 `PLANNER_RESPONSE` 的 usage 全零（中断/报错形态）时，`lastRequest` 不得被归零，`contextOccupancy` 取上一个有效 step；没有 usage 行的会话返回无 `sessionSpend`（absent/unsupported），不是全 0 的“已花费 0”。
- [x] `observedAt` 臂：读数带最后一步时间戳，`pickFresherTokenUsage` 能用它判断新旧；陈旧读数不会覆盖更新的 live 读数。
- [x] 能力与路由臂：`supportsTokenUsage` 改为 true；`GET /api/providers/sessions/<id>/token-usage` 对 agy 返回上述读数，`data.unsupported` 不存在或为 false；`/cost` 面板出现数值行（provider 归因由前一条修）。
- [x] 前端臂：历史会话重新打开后 composer chip 显示 `contextOccupancy.used/total`（非零、不闪 0），非当前会话的 `token_budget` 不覆盖当前 chip（扩展 `src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` 加 agy 一例）。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-token-usage.test.ts server/modules/providers/tests/agy-read-facets.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exit 0；`npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删除 `sessionSpend` 聚合，AC2/AC6 必须红；恢复后全绿。

## DoD

真实 agy 会话（优先复用 proposal 的对象会话 `32f3bea4-69a3-41d8-a1ed-24a451533196`，506 step；若已被清理则用同形状的新会话）：

- `GET /token-usage` 返回 `sessionSpend.inputTokens ≈ 39,386,398`（±fixture 行差）、`contextOccupancy.used ≈ 48,999`、`contextOccupancy.total === 200_000`（v4.1flash），`observedAt` 非空；
- `cacheHitRatio ≈ 0.945`、`fresh ≈ 2,160,286`，不得出现 1723%；
- 页面 `/cost` 出现数值行，历史会话重新打开后 chip 非零；provider 标签由 `agy-command-provider-attribution` 修正后显示 Antigravity。

把原始 JSON、transcript 行、页面截图贴进 Evidence。仅 fake 绿、页面仍无数值不算达成。

## Touches

- tasks/agy-historical-token-usage.md (self)
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/agy-token-usage.provider.ts (new)
- server/modules/providers/list/agy/sessions/agy-transcript-reader.ts
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/agy-token-usage.test.ts (new)
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/fixtures/agy-transcript-rows.jsonl
- server/modules/commands/tests/commands.test.ts
- src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
- docs/evidence/agy-token-usage/README.md
- docs/evidence/agy-token-usage/implement-token-usage.json (new)
- docs/evidence/agy-token-usage/implement-cost-command.json (new)
- docs/evidence/agy-token-usage/implement-cost-panel-report.json (new)
- docs/evidence/agy-token-usage/implement-cost-panel.png (new)
- docs/evidence/agy-token-usage/implement-chip-probe.json (new)
- docs/evidence/agy-token-usage/implement-chip.png (new)
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv

## ADR-007 暗轴

该轴仍暗,理由:本任务只把 agy 历史 token 读面从桩换成 transcript 聚合与读数，未改变模块边界或导入图，未取得 L_D/L_G 读数。
