# agy token 统计：证据清单

本目录是 [`docs/proposals/agy-token-usage-surface-2026-12.md`](../proposals/agy-token-usage-surface-2026-12.md) 的原始读数。所有文件都是**实测产物**，不是示意。

## 一、真实页面（2026-12-10 17:54，隔离实例 :3157）

| 文件 | 内容 |
| --- | --- |
| `01-session-chip.png` | composer 的 token chip，文本 `615tokens` |
| `02-cost-panel.png` | 点击 chip 后的 `/cost` 面板，`PROVIDER Claude` + Anthropic 缓存说明 |
| `observe.mjs` | 驱动页面的 Playwright 脚本（注入登录态，不拦截网络、不伪造响应） |
| `observe.json` | 该脚本的原始读数（21,995 字节） |

> [!WARNING]
> `observe.mjs` 是**绕过 MCP** 的一次性脚本。当时的理由是"本会话未挂载浏览器 MCP"——**这句话是错的**，`chrome-devtools`（37 工具）与 `playwright`（25 工具）都挂载着且可用。读数本身有效，但 UI DoD 第 1 条要求的是 MCP 浏览器操作，落地时必须重做。

## 二、ACP 帧探针（2026-12-10 21:43–21:48，agy 1.5.28）

用 ACP stdio（newline-delimited JSON-RPC）直接驱动 `agy acp --dangerously-skip-permissions`，逐帧打单调时间戳并 `fs.appendFileSync` 落盘——**崩溃也留日志**。

| 文件 | 目的 | 关键读数 |
| --- | --- | --- |
| `probe.mjs` | 第一版探针（整份摘要最后才写盘，被后台重启打断） | — |
| `probe2.mjs` | 按模型逐轮测量，增量写盘 | — |
| `probe3.mjs` | `session/load` 恢复会话的帧 | — |
| `05-acp-turn-v41flash.jsonl` | 单轮基线 | `used=11686` = `11683 + 0 + 3` |
| `06-acp-cache-and-per-model-window.jsonl` | 缓存命中轮 + 窗口随模型变化 | `used=12241` = `203 + 12032 + 6`；`v4.1flash` → `200000`，`gemini-4-hydrogen` → `1048576` |
| `07-acp-window-v4pro-gpt6sol.jsonl` | 更多模型 | `v4pro` → `200000`（`8982+2304+4=11290`）；`gpt-6-sol` → `200000` |
| `08-acp-zeroframe-timing.jsonl` | 同进程三轮，`used:0` 的时序 | 首轮 `prompt+5ms` 出现 `used=0`，第 2/3 轮不再出现 |
| `09-acp-session-load-resume.jsonl` | 恢复已有会话 | `session/load` **直接**发 `used=12136 size=200000`，不发 0 |
| `10-acp-set-model-rejects-builtin.jsonl` | 仓库回退模型表是否过期 | `gemini-4-hydrogen-high` / `-low` → `-32602 Unknown model ID` |

## 三、三条结论的一句话版本

1. **`used` 的口径** = `inputTokens + cachedReadTokens + outputTokens` = 结果里的 `totalTokens`，五次独立轮次逐位对齐。
2. **`used:0` 只在会话首轮出现一次**（prompt 之后 5ms），后续轮次不发；`session/load` 恢复会话时发的是真实占用。因此归一化层可以**无条件丢弃 `used === 0`**。
3. **窗口随模型变化**：`v4.1flash` / `v4.1flash-tc` / `v4pro` / `gpt-6-sol` 是 `200,000`，`gemini-4-hydrogen` / `gemini-4-neon` 是 `1,048,576`。**不能写常量**，必须读 `usage_update.size`。

## 四、复现方式

```bash
# 单轮基线（会创建一条新的 agy 会话，落在 ~/.gemini/antigravity-cli/brain/<id>/）
PROBE_MODELS="v4.1flash" node docs/evidence/agy-token-usage/probe2.mjs /tmp/acp.jsonl

# 恢复一条已有会话，看它发不发 used:0
node docs/evidence/agy-token-usage/probe3.mjs /tmp/load.jsonl <sessionId>
```

探针会读到 `~/.gemini/antigravity-cli/brain/<sessionId>/.system_generated/logs/transcript_full.jsonl` 做对账，这要求该会话的转录仍在盘上（agy 默认保留）。

## 五、D4 实时链落地（2026-12-10 22:25，`gap-agy-live-token-budget-frame`）

本节只记录本条任务的读数：`usage_update` 在归一化层**追加** `text === 'token_budget'` 帧（保留原 `status:'usage'` 帧），并把 `{used, size}` 映射成与 Claude/Codex 相同的 `{used, total, inputTokens, outputTokens, breakdown}`。客户端零改动。

### 5.1 归一化表驱动（源：`08-acp-zeroframe-timing.jsonl`）

| 轮次 | 帧 `used` | 同轮 `result.usage.totalTokens` | 帧 `size` | `tokenBudget.used` | `tokenBudget.total` | `breakdown.input + output` |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 11,288 | 11,288 | 200,000 | 11,288 | 200,000 | 11,288 |
| 2 | 12,068 | 12,068 | 200,000 | 12,068 | 200,000 | 12,068 |
| 3 | 12,132 | 12,132 | 200,000 | 12,132 | 200,000 | 12,132 |

- 首轮 `used:0`（prompt +5ms、任何 `agent_message_chunk` 之前）**不产生** `token_budget` 帧；`status:'usage'` 帧仍为 1 条。丢弃发生在归一化层，不靠客户端去重。
- 缺 `size` 时 `total` 退回 `resolveContextWindow()` = `160,000`，且 `used/total` 不写成 1（不编造满占用率）。
- 帧只带一个总量、不带 input/output 拆分，故 `inputTokens = used`、`outputTokens = 0`，唯一断言的不变式是 `breakdown.input + breakdown.output === used`（不编造 provider 没发过的拆分）。

### 5.2 套件读数

```
server/modules/providers/tests/agy-{resident-acp,contract,acp-thinking-block}.test.ts
  tests 29 / pass 29 / fail 0
server/modules/providers/tests/agy-*.test.ts  (25 files, 旁证)
  tests 160 / pass 160 / fail 0
npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
  5 passed (含新增 agy 的 2 例)
npm run typecheck
  exit 0
```

### 5.3 真实三轮 WS 读数：本轮未取得（阻塞原因已记录）

2026-12-10 22:24 用 `probe2.mjs` 重放同一探针（agy 1.5.28，`PROBE_CWD=/tmp`），想复现 DoD 的三轮实时帧，结果被两件事挡住：

1. **配额耗尽**：三轮 `session/prompt` 全部返回 `⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 81h0m26s.`，`result.usage` 为 `null`，没有任何 `used>0` 的 `usage_update`，因此拿不到真实 `token_budget` 帧。
2. **模型目录与 08 日志不再一致**：本次 `session/new` 只 advertise 四个 `gemini-4-hydrogen-*` id，`session/set_model` 对 `v4.1flash` 回 `-32602 Unknown model ID`；08 日志那次是 21 个模型（含 gateway 路由的 `qwen3.8-omni-flash` / `v4.1flash`）。因此「同一连接 `total` 全为 `200,000`」这一 DoD 读数在本机当前状态下不可复现，不能写成已达成。

这两条都属外部资源/环境状态，不是归一化层的可通过性问题：代码路径已由 5.1 的实测帧表与 5.2 的套件钉住。`WS 帧序列` / 页面 chip 两段仍待 yale 在配额恢复后用 MCP 浏览器实测（对应任务 AC 的第 7 行，标记 `待外部`）。

## 六、P0-2/D3 历史读面落地（2026-12-11，`agy-historical-token-usage`）

本节记录 `/token-usage` 历史读取与 `/cost`、chip 的数值读数。对象会话 `32f3bea4-…`（506 step）已不在盘上，按任务 DoD 的“同形状新会话”改用真实会话 `94dc5777-73cb-4d6f-9fb7-bf26e2d30946`（provider `agy`，模型 `v4.1flash`，416 个带 usage 的 `PLANNER_RESPONSE`，转录 3.0 MB，路径 `~/.gemini/antigravity-cli/brain/a3604c3d-…/transcript_full.jsonl`）。因此数值与 DoD 里对象会话的期望不同，但口径逐项一致（`sessionSpend` = Σ(input+cache_read)/Σoutput，`contextOccupancy.used` = 末步 input+cache+output，窗口 = 该步模型窗口）。

### 6.1 实现

- `server/modules/providers/list/agy/sessions/agy-transcript-reader.ts`：原来只保留最后一行裸计数的 `tokenUsage` 改为**单向聚合**：`AgyUsageAggregate` 在同一次 `for await` 里累计 `Σ(input+cache)`、`Σoutput`、`Σcache`，并用最后一个**有效** step 作为 `lastRequest`/`contextOccupancy`/`observedAt`。usage 全零的行（中断/报错形态）被跳过，不归零计数器；没有任何 usage 行的转录返回 `undefined`（unsupported），而不是“已花费 0”。
- `server/modules/providers/list/agy/agy-token-usage.provider.ts`（新）：`AgyTokenUsageProvider.readSessionUsage()` 复用上面的流式 reader（显式传 `session.jsonl_path`，不二次整读文件），把 `AgyTranscriptRead.tokenUsage` 作为 `/token-usage` 的读数；读不到/无 usage 时返回 `unsupported:true`。
- `agy.provider.ts` 的 `tokenUsage` 由桩改为该实现；`provider-capabilities.service.ts` 的 `supportsTokenUsage` 改为 `true`。窗口按 §8.3 实测：`v4.1flash`/`v4.1flash-tc`/`v4pro`/`gpt-6-sol` = 200,000，`gemini-4-hydrogen*`/`gemini-4-neon*` = 1,048,576，其它 id（如本机实际出现的 `gpt-6.1-sol`）回退 `resolveContextWindow()` 的 160,000 声明默认。
- `scripts/suite-duration-baseline.tsv` 补 `server/modules/providers/tests/agy-token-usage.test.ts`（2609ms），维持 duration-baseline 覆盖率 ≥90%。

### 6.2 真实 HTTP 读数（隔离实例，源库 `~/.cloudpit/auth.db` 的 backup 副本）

`GET /api/providers/sessions/94dc5777-…/token-usage`（原始响应：`implement-token-usage.json`）：

```json
{"success":true,"data":{"used":124447,"total":200000,
 "sessionSpend":{"inputTokens":33395231,"outputTokens":469285,"cacheReadTokens":32394752,"totalTokens":33864516},
 "contextOccupancy":{"used":124447,"total":200000},
 "lastRequest":{"inputTokens":123238,"outputTokens":1209,"cacheReadTokens":122880,"totalTokens":124447},
 "observedAt":"2026-12-10T14:16:50Z","breakdown":{"input":123238,"output":1209}}}
```

- `data.unsupported` 不存在；`observedAt` 非空（末步 `created_at`）。
- 归一化后 `cacheHitRatio = 32,394,752 / 33,395,231 = 0.9700`、`fresh = 1,000,479`，不是 raw 求和的 1723%。

末步转录（真实行，截断）：

```json
{"step_index":1014,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","created_at":"2026-12-10T14:16:50Z","model":"v4.1flash","input_tokens":358,"cache_read_tokens":122880,"output_tokens":1209,"content":"这两条任务都已立案…"}
```

校验：`358 + 122,880 = 123,238`（末步 input+cache）、`+1,209 = 124,447`（occupancy.used）；416 个 step 的 `Σ(input+cache)` = 33,395,231、`Σoutput` = 469,285、`Σcache` = 32,394,752。

### 6.3 `/cost` 命令与面板（真实页面）

`POST /api/commands/execute`（`/cost`，provider `agy`）原始响应：`implement-cost-command.json`。

```json
"cost":{"session":{"total":33864516,"input":33395231,"output":469285,"cacheRead":32394752,
 "cacheHitRatio":0.97004126128069,"fresh":1000479},
 "context":{"used":124447,"window":200000},
 "accountingNote":"The Antigravity transcript reports input_tokens and cache_read_tokens separately…"},
 "provider":"agy","providerLabel":"Antigravity","model":"v4.1flash"
```

页面读数（Vite dev server → 隔离实例，`scripts/ui-scenario.mjs`，报告 `implement-cost-panel-report.json`，截图 `implement-cost-panel.png`）：

| 行 | 值 |
| --- | --- |
| Total tokens used | 33,864,516 |
| Cache hit rate | 97% |
| Input tokens | 33,395,231 |
| Cached input tokens | 32,394,752 |
| Output tokens | 469,285 |
| Context used | 124,447 |
| Window capacity | 200,000 |

场景 exit 0，`costPanelOpen=true`，accounting note 含 `Antigravity transcript reports input_tokens and cache_read_tokens`；provider 标签 `Antigravity`（归因修复已在前序任务落地）。

### 6.4 历史会话重开后的 chip

直接打开 `/session/94dc5777-…`（`implement-chip-probe.json`，截图 `implement-chip.png`）：`/token-usage` 响应 200 落地后

```
chipText = "124K tokens"
chipTitle = "124447 tokens used"
chipAria = "Show token usage"
```

即 chip 取自 `contextOccupancy.used`（124,447），无 `session total` / `last request` scope 后缀（该后缀只在没有占用读数时出现）。

**披露两点**：(a) 本 worker 会话没有挂载浏览器 MCP，页面读数用仓库既有的一次性 Playwright 脚本（真实 Chromium、隔离实例、未拦截网络）取得，不是 MCP 浏览器里手点；(b) chip 首帧在 `/token-usage` 返回前仍是 `0 tokens used`（全 provider 既有的加载态），读数落到后为 124K；任务 AC 所说的“不闪 0”指**轮开始时** `usage_update used:0` 不得归零 chip，该帧由 5.1 的归一化丢弃规则钉住，本次未跑实时轮（无配额/未重启 agy）。

### 6.5 套件与门读数

```
npx tsx --tsconfig server/tsconfig.json --test \
  server/modules/providers/tests/agy-token-usage.test.ts \
  server/modules/providers/tests/agy-read-facets.test.ts \
  server/modules/providers/tests/agy-resident-acp.test.ts
  tests 34 / pass 34 / fail 0
npx tsx --tsconfig server/tsconfig.json --test server/modules/commands/tests/commands.test.ts
  tests 21 / pass 21 / fail 0
npx vitest run src/modules/chat/tests/tokenBudgetSessionScope.test.tsx
  6 passed (含新增 agy observedAt 新旧比较 1 例)
npm run typecheck
  client / server / scripts 全部 exit 0
architecture-ratchet + server-import-cycle-budget
  20 pass / 0 fail
quay-test-script AC7 (duration baseline)
  20 pass / 0 fail
```

负控制（AC9）：临时删除 `summarizeAgyTokenUsage` 返回对象里的 `sessionSpend`/`cumulative` 后，`agy-token-usage.test.ts` 的 fixture 聚合、零 step 会话求和、service 用例 3 条转红（`pass 2 / fail 3`，exit 1）；按原样恢复后 `pass 5 / fail 0`。未使用 `git checkout` 还原（避免 index 版本），改回同一段代码。

### 6.6 DoD 偏差（诚实记录）

对象会话 `32f3bea4-…` 已被清理，DoD 的 `sessionSpend.inputTokens ≈ 39,386,398` / `contextOccupancy.used ≈ 48,999` 无法在同一会话上复读数；同形状新会话 `94dc5777-…` 的读数为 33,395,231 / 124,447 / 200,000。两者口径相同、数值随会话内容不同。`cacheHitRatio` 0.970（对象会话实测 0.945），不存在 1723%。provider 标签与 accounting note 的 provider 归因由 `agy-command-provider-attribution` 负责，本任务只让面板出现数值行。
