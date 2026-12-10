# agy 会话的 token 统计：现状实测与改进方案

状态：提案（未实现）。本文件只依据实测读数与源码定点，不含推测性结论。
范围：agy 会话页 composer 中的 token chip、`/cost` 面板、`GET /sessions/:id/token-usage`，以及喂给它们的实时帧。
对象会话：`32f3bea4-69a3-41d8-a1ed-24a451533196`（provider `agy`，唯一测量样本，506 个 planner step）。

---

## 0. 结论摘要

1. **chip 上的数字不是"不可用"，而是"用错了口径"**：`615 tokens` 恰好等于最后一个 step 的 `input_tokens (493) + output_tokens (122)`，把 `cache_read_tokens (48,384)` 整块丢掉了。该会话真实的最新请求占用是 **48,877**（prompt）；按 Claude 同一口径再计 output 则为 **48,999**。会话累计输入（含缓存读）约 **39.39M**。
2. **agy 的占用读数已经产生，但没有任何消费者**：ACP 的 `usage_update` 被规范化成 `kind:'status', status:'usage'` 并交给 writer，而客户端的 `status` 分支只认 `text === 'token_budget'` 这一种词表，其余静默忽略。§8 已用 ACP 探针**实测到这些帧**（含帧内的 `used` / `size` 与时间戳），但"帧到达浏览器"这一段仍是源码路径核对，未做浏览器侧观测。
3. **`/cost` 把一个 agy 会话标成了 Claude 并提供 Anthropic 的缓存口径说明**：`commands.routes.ts` 的 `MODEL_PROVIDERS` 白名单里没有 `agy`，`readModelProvider('agy')` 直接回落成 `'claude'`。这会同时污染 provider 标签、accounting note，以及 `/models` 命令列出的模型清单。
4. **窗口不是一个常量**：实测 `v4.1flash` / `v4.1flash-tc` / `v4pro` / `gpt-6-sol` 都是 **200,000**，`gemini-4-hydrogen` / `gemini-4-neon` 是 **1,048,576**。对象会话 506 步全是 `v4.1flash`，所以它的真实占用是 `48,999 / 200,000 ≈ 24.5%`；把它算成 `/ 1,048,576` 会得到 4.7%，低报 5.24 倍。原稿里"窗口取 ACP 实测的 1,048,576"已被这条实测推翻并改正（见 §8.3）。

---

## 1. 实测证据

### 1.1 真实页面（隔离实例，非生产库）

隔离实例：`scripts/isolated-instance.sh`，源库 `~/.cloudpit/auth.db` 的副本，端口 3157。
页面驱动：**本节初稿写的是"本会话未挂载浏览器 MCP"，这句话是错的，已更正**。实测 `chrome-devtools`（37 个工具）与 `playwright`（25 个工具）在本会话都是挂载状态，`list_pages` 可正常返回。下面的读数来自一次性 Playwright 脚本（`observe.mjs`）——这是本仓库既有的替代做法（见 `docs/evidence/cockpit-knowledge-decision-handoff.md`）——**但既然 MCP 可用，就不该拿替代品当理由**。读数值本身有效（真实 DOM、隔离实例、不拦截网络、不伪造响应），但 UI DoD 第 1 条（"MCP 浏览器实际操作"）当时**并未按字面满足**，P1 落地时必须用 `chrome-devtools` MCP 重做一次。脚本与原始读数：`docs/evidence/agy-token-usage/observe.mjs`、`observe.json`。

| 读数 | 值 |
| --- | --- |
| chip 文本 | `615tokens` |
| chip `title` | `615 tokens used` |
| chip `aria-label` | `Show token usage` |
| chip 是否是全页唯一的 token 计数 | 是（`tokenTitles` 只有一条） |
| 点击后 `/cost` 面板的 PROVIDER | `Claude` |
| `/cost` 面板的 CACHE ACCOUNTING | 逐字等于 `COST_ACCOUNTING_NOTES.claude`（Anthropic `cache_read_input_tokens` 那段） |
| `/cost` 面板的数值行 | 一条都没有（`cost-panel` 只剩 telemetry 头与 note） |

截图：`docs/evidence/agy-token-usage/01-session-chip.png`、`02-cost-panel.png`。

### 1.2 接口读数

```
GET /api/providers/sessions/32f3bea4-…/token-usage   200
{"used":0,"inputTokens":0,"outputTokens":0,"breakdown":{"input":0,"output":0},
 "unsupported":true,"message":"Antigravity token usage is not read in M1."}

GET /api/providers/sessions/32f3bea4-…/messages?limit=2&offset=0   200  (total=1223)
"tokenUsage": {"inputTokens":493,"outputTokens":122,"cacheReadTokens":48384}
```

注意第二条：**没有** `sessionSpend`、**没有** `contextOccupancy`、**没有** `observedAt`、**没有** `usageScope`。它是 506 个 step 里最后一个 step 的裸计数。

### 1.3 转录真值（`transcript_full.jsonl`，1194 行）

| 量 | 值 |
| --- | --- |
| 带 usage 的 `PLANNER_RESPONSE` | 506（覆盖率 506/506，无缺失） |
| Σ `input_tokens` | 2,160,286 |
| Σ `cache_read_tokens` | 37,226,112 |
| Σ `output_tokens` | 333,527 |
| 归一并集（input+cache） | 39,386,398 |
| 最后一个 step | input 493 / cache 48,384 / output 122 |
| 一步内 `cache_read ≤ input` 的步数 | **36 / 506**（即 93% 的步里 cache 远大于 input） |
| 每步 prompt 的 p50 / p90 / max | 79,682 / 121,633 / 134,444 |
| 单步 prompt 在会话中回落（<前一步 90%）的次数 | 13（发生在上下文压缩点） |
| 记录字段 | `input_tokens, cache_read_tokens, output_tokens`（**无** `cache_write`、**无** `total_tokens`、**无** `thought_tokens`） |

### 1.4 实时帧确实存在（推翻了一个先前假设）

`agy-acp-normalize.ts:231`：

```ts
if (kind === 'usage_update') {
  const used = typeof update.used === 'number' ? update.used : null;
  const size = typeof update.size === 'number' ? update.size : null;
  return [createNormalizedMessage({ ...base, kind: 'status', status: 'usage',
    tokens: used ?? undefined, context: { used, size } })];
}
```

`agy-host-driver.provider.ts:564` 把这个数组逐条 `active.writer.send(message)`。
实测帧样本（`tests/fixtures/agy-acp-frames.jsonl` 第 8–9 行，provenance=measured）：轮前 `{"used":0,"size":1048576}`，轮后 `{"used":12136,"size":1048576}`。

也就是说：**窗口容量和每轮占用都进入了服务端的帧流，并被交给 writer**。§8 的 ACP 探针已经实跑了多轮真实 agy 会话，拿到了这些帧的逐帧时间戳（见 `docs/evidence/agy-token-usage/05-*.jsonl` … `09-*.jsonl`）；但**帧到达浏览器**这一段本提案只做了源码核对（`writer.send` → session-host 转发 → 客户端 `case 'status'`），未做浏览器侧观测。下一环是确定的：全仓 `src/` 没有任何代码读 `msg.tokens` 或 `msg.status === 'usage'`。

> [!IMPORTANT]
> 上面这一对 fixture 帧的 `size: 1048576` **不能**当作窗口常量使用。§8 第 3 项已实测：窗口随模型变化，`v4.1flash` / `v4pro` / `gpt-6-sol` 都是 **200,000**，只有 `gemini-*` 系列是 **1,048,576**。fixture 会话用的是 `gemini-4-hydrogen-high`，而本提案的对象会话 506 步全部是 `v4.1flash`——即对象会话的真实窗口是 **200,000**，原稿 §5 P0-2 里"窗口取 1,048,576"是错的，已按实测改为从 `usage_update.size` 读取。详见 §8。

### 1.5 构建与源码的一致性（前置检查）

`dist/build-info.json` 的 `gitSha` 是 `3d90d84c6`，HEAD 是 `1d8385dfb`，两者不同；`3d90d84c6` 是 HEAD 的祖先。对 token 链路逐文件做 `git diff HEAD 3d90d84c6`，**唯一差异**是 `src/modules/chat-session/hooks/useChatProviderState.ts`（codebuddy 相关），与本节所有结论无关。因此 §1.1 的页面读数描述的就是 HEAD 的 token 路径。

---

## 2. 四条通道现状

```mermaid
flowchart LR
  A["transcript_full.jsonl<br/>506 step 的 input/cache/output"] --> B["agy-transcript-reader<br/>只取最后一行裸计数"]
  B --> C["GET /messages<br/>tokenUsage = {493,122,48384}"]
  C --> D["useSessionStore / useChatSessionState<br/>authoritativeReading"]
  D --> E["TokenUsageSummary<br/>493+122 = 615"]
  D --> F["/cost → buildCostView<br/>只读 sessionSpend/contextOccupancy<br/>→ 全部为空"]

  G["ACP usage_update<br/>{used,size}"] --> H["normalize: status:'usage'<br/>context:{used,size}"]
  H --> I["websocket 转发（源码路径已核对）"]
  I --> J["useChatRealtimeHandlers<br/>只认 text==='token_budget'<br/>→ 丢弃"]

  K["agy.provider.ts<br/>tokenUsage 硬编码 unsupported"] --> L["GET /token-usage<br/>used:0, unsupported:true"]
  L --> M["setAuthoritativeReading<br/>（被 615 那条盖掉）"]

  N["commands.routes MODEL_PROVIDERS<br/>无 'agy'"] --> O["readModelProvider('agy')<br/>= 'claude'"]
  O --> F
  O --> P["/models 列出 Claude 的模型"]
```

| 通道 | 数据源 | agy 实际产出 | 被谁消费 |
| --- | --- | --- | --- |
| 历史页 `tokenUsage` | 转录最后一行 | 裸计数，无时间戳、无累计 | chip + `/cost`（后者用不上） |
| `/token-usage` | `agy.provider.ts` 常量桩 | `unsupported:true, used:0` | 被历史页读数覆盖 |
| 实时 `token_budget` | — | **不存在 agy 生产者** | — |
| 实时 `status:'usage'` | ACP `usage_update` | `context:{used,size}` 已送达 | **无人消费** |

---

## 3. 缺陷清单

### D1（P0）「输入是否含缓存」在 agy 上被反着理解，chip 因此少报 79.5 倍

`agy-transcript-reader.ts:189-193` 把原始字段原样搬运：

```ts
tokenUsage = {
  inputTokens: Number(row.input_tokens ?? 0),      // 493
  outputTokens: Number(row.output_tokens ?? 0),     // 122
  cacheReadTokens: Number(row.cache_read_tokens ?? 0), // 48,384  ← 另立门户
};
```

而共享契约（`server/shared/types/interfaces.ts:195`）明确写着 cache 是 input 的**子集**、`inputTokens + outputTokens` 已覆盖它。`TokenUsageSummary.tsx:103-106` 因此算出 `493 + 122 = 615`。

同一份代码里已有正确先例：`claude-token-usage.provider.ts:110-115` 把 `inputTokens` 定义为 `input_tokens + cache_read + cache_creation`，即"reader 负责把缓存折进 input"。agy 的 reader 少做这一步，**契约本身不需要改**。

- 影响：chip 少报（615 vs 48,877，79.5 倍）；若有人按 raw 求和算会话总量，会得到 2.49M 而不是 39.72M（低报 15.9 倍）。
- 反证：把 raw Σ 直接当成 `sessionSpend` 交给 `buildCostView`，`cacheHitRatio = cacheRead / input` 会得出 **1723%**、`fresh` 被 clamp 到 0（单步更极端：48,384 / 493 ≈ 9814%）。这两个派生量是“归一化缺失”的机械证据——真实缓存命中率是 94.5%。

### D2（P0）`MODEL_PROVIDERS` 缺 `agy`，静默把 agy 说成 Claude

`server/modules/commands/commands.routes.ts:45-61`：

```ts
const MODEL_PROVIDERS = ["claude", "cursor", "codex", "opencode"];   // 无 agy、无 codebuddy
const readModelProvider = (value) => {
  if (typeof value !== "string") return "claude";
  const normalized = value.trim().toLowerCase();
  return MODEL_PROVIDERS.includes(normalized) ? normalized : "claude";   // agy → claude
};
```

- `commands.routes.ts:343` 把结果写进 `data.provider`，`CostContent.tsx:310` 据此渲染 `PROVIDER Claude`。
- `server/modules/providers/services/sessions/cost-view.ts:251` 用同一个（已污染的）id 选 accounting note，于是 agy 会话拿到 Anthropic 的说明（`COST_ACCOUNTING_NOTES.claude`，见 `cost-view.ts:16-19`）。
- `commands.routes.ts:323` 的 `/models` 也会以 `'claude'` 调目录：agy 会话里执行 `/models` 会列出 Claude 的模型清单。
- 反证它确实是"污染"而非"未支持"：`src/shared/utils/providerDisplay.ts:9` 里 `agy: 'Antigravity'` 早就存在，`provider-model-merge.ts:83` 也有 `agy: {productLabel:'Antigravity', vendorLabel:'Google'}`。标签机制没问题，是到达时 id 已经错了。

### D3（P1）`/token-usage` 是声明式桩，不是"读不到"

`agy.provider.ts:40-49` 返回 `unsupported:true`，`message` 里写的是 `not read in M1`。这是**按里程碑主动不实现**，不是故障。但它的后果是：`useChatSessionState.ts:1138` 的初始 fetch 拿回一个全零读数，只因为 `pickFresherTokenUsage` 认不出时间戳才没把 615 覆盖掉；一旦两侧都带上 `observedAt`，这个桩会变成"更新的旧数据"。

同时 `provider-capabilities.service.ts:474` 写着 `supportsTokenUsage: false`，而全仓 `src/` 没有任何代码读这个字段（只有 `useChatProviderState.ts:88` 的类型声明）。真正诚实的开关存在，却没人用。

### D4（P1）实时占用通道已通、词表不通

见 §1.4。`useChatRealtimeHandlers.ts:692` 的分支是：

```ts
if (msg.text === 'token_budget' && msg.tokenBudget) { … } else if (msg.text && sid) { … }
```

`status:'usage'` 帧既没有 `text` 也没有 `tokenBudget`，两个分支都不进，静默丢弃。`useChatMessages.ts:718` 又把 `status` 整体当控制事件跳过。

- 影响：agy 页面上 `liveFrame` 永远为 null，chip 只能靠历史页；一轮结束后要等下一次历史刷新才动。
- 附带问题：`observedAt` 缺失（D1 的副产物），使 `tokenUsageFreshness.ts` 的乱序保护对 agy 完全失效——无时间戳的读法永远压不过有时间戳的，也只能被"后来者"覆盖。

---

## 4. 为什么"agy 的缓存语义与共享契约冲突"这个判断要修正

先前观察（cache 远超 input）是真的，但推论错了。契约要求的是**每个 provider 的 reader 交出的 `inputTokens` 已经是整段 prompt**；Claude 的 reader 做的是 `input + cache_read + cache_creation`，Anthropic 的原始 API 同样把这三者分开报。

所以 agy 不需要特殊契约、不需要新字段、不需要动 `ProviderTokenUsageCounts`。需要的是让 agy 的 reader 与 Claude 的 reader 遵守同一条归一化规则。归一化之后的派生量自洽：

| 量 | 原始数直接喂契约 | 归一化后 |
| --- | --- | --- |
| `cacheHitRatio` | 1723% | 94.5%（37,226,112 / 39,386,398） |
| `fresh` | 0（被 clamp） | 2,160,286（真实的新增 prompt 字节） |
| `sessionSpend.totalTokens` | 2,493,813（低报 15.9 倍） | 39,719,925 |

唯一需要新增的，是 `cost-view.ts` 里一行 agy 的 accounting note，把"raw 分开报、本面板已归一"这件事写明白，避免下一个人再把 cache 加一遍。

---

## 5. 改进方案

三档独立可落地，P0 两项互不依赖。

### P0-1 修 D2：让 provider id 不再被静默改写

- `commands.routes.ts:45` 的 `MODEL_PROVIDERS` 补齐 `'agy'`、`'codebuddy'`（与 `src/shared/constants.ts:390` 的 `PROVIDER_ORDER` 对齐）；
- `MODEL_PROVIDER_LABELS`（:47）补两行；
- `readModelProvider` 的兜底不再返回 `'claude'`：未知 id 原样返回，让 `getProviderModels` 用它自己的 `UNSUPPORTED_PROVIDER` 明确失败。**静默归因给某个具体产品是这里唯一不可接受的选项**——它会把"没支持"伪装成"支持了但数字是别人的"。

验收：
- agy 会话 `/cost` 的 PROVIDER 显示 `Antigravity`；
- accounting note 不再是 Anthropic 那段；
- agy 会话 `/models` 列出 `gemini-4-hydrogen` / `gemini-4-neon` 而不是 Claude 的模型（**注意**：仓库的 `AGY_PREDEFINED_MODELS` 回退表已经过期，§8.3 记录了；这里断言的应是 CLI 实际输出的那份）；
- `commands.test.ts` 增一例：`provider:'agy'` 的 `/cost` 返回 `data.provider === 'agy'`；一例：`provider:'not-a-provider'` 不再回落为 `'claude'`。

### P0-2 修 D1：让 agy 的 reader 交出整段 prompt，并给出真实占用

在 `agy-transcript-reader.ts` 的 `PLANNER_RESPONSE` 分支（:165-195）聚合，而不是只保留最后一行：

- `sessionSpend = { inputTokens: Σ(input+cache), outputTokens: Σoutput }`；
- `lastRequest = { inputTokens: 末步(input+cache), outputTokens: 末步 output, cacheReadTokens: 末步 cache }`；
- `contextOccupancy = { used: 末步(input+cache+output), total: 该 step 的模型窗口 }`。**窗口不能写常量**：§8 第 3 项实测同一台机器上 `v4.1flash` / `v4pro` / `gpt-6-sol` 是 `200,000`，`gemini-4-hydrogen` / `gemini-4-neon` 是 `1,048,576`。读取顺序为 `usage_update.size`（实时帧，最权威）→ 模型目录里的窗口（若有）→ `resolveContextWindow()` 的 `DEFAULT_CONTEXT_WINDOW`（`160,000`，仅作最后兜底）。对象会话 506 步全是 `v4.1flash`，所以它应显示 `48,999 / 200,000`，而不是 `/ 1,048,576`；
- `observedAt = 末步 created_at`；
- 保留 `used`/`inputTokens`/`outputTokens`/`breakdown` 的 legacy 字段（老消费方仍在读），值取最新请求而非会话累计——与 `claude-token-usage.provider.ts:213-216` 的约定一致。

注意两点：
1. **单文件不能整读**：该转录 2.5 MB / 1194 行，Claude 侧有 4 MB 尾部快路径（`claude-token-usage.provider.ts:22`）。agy 的 `readAgySessionTranscript` 已经是流式逐行，聚合应搭同一个 `for await`，不要二次开文件。
2. **必须跳过 usage 全零的 step**，理由同 `claude-token-usage.provider.ts:186`：中断/报错行会写全零，让它赢下"最新请求"会把计数器归零。本样本里 506/506 步都有 usage，但这条防御要照抄，否则会在别的会话上复发。

验收：
- `GET /token-usage` 对样本会话返回 `sessionSpend.inputTokens ≈ 39,386,398`、`contextOccupancy.used ≈ 48,999`、`contextOccupancy.total === 200_000`（口径已在 §8 第 1 项钉死：`used` = `input + cache_read + output`）；
- `cacheHitRatio ≈ 0.945`、`fresh ≈ 2,160,286`（用 `buildCostView` 直接算，断言不再出现 1723%）；
- 单测文件 `agy-token-usage.test.ts`：以 `tests/fixtures/agy-transcript-rows.jsonl` 构造，覆盖 (a) 正常聚合、(b) 全零 step 被跳过、(c) 无 usage 的会话返回无 `sessionSpend` 而不是零。

### P1 修 D4：接通实时占用（已裁定：选项 A）

> 已单独立案：`tasks/gap-agy-live-token-budget-frame.md`（只含 D4 的实时链；P0-1 / P0-2 / D3 是另一条机制，未并入）。本节的验收口径就是那条任务的 AC。

**裁定结果：选项 A。** 两个候选如下，保留记录以说明为什么不选 B：

**选项 A（已采纳）**：在 `normalizeAgyAcpUpdate` 里把 `usage_update` 同时归一成 `token_budget` 形状（`{used, total: size, ...}`），复用前端既有的 `msg.text === 'token_budget'` 通道。理由：那条通道的语义（"最新一轮的占用，不是会话累计"）恰好就是 `usage_update` 的语义，且 `/cost` 已经被约定永不接受 live frame，不存在污染风险。
**选项 B（已否决）**：在 `useChatRealtimeHandlers.ts:692` 增加 `msg.status === 'usage'` 分支，读 `msg.context.used/size`。更直白，但会让客户端多一套 provider 专属词表。

**实现形状（不要另造词表）**：`buildTokenBudget`（`claude-runtime.provider.ts:1248-1270`）已经就是目标形状：`used = inputTokens + outputTokens`（其中 `inputTokens` 已折入 cache），`total = resolveContextWindow(profileContextWindow)`。agy 的归一化只需要把 ACP 的 `{used, size}` 映射成 `{used, total: size, inputTokens, outputTokens, breakdown}`，**不需要**在客户端新增字段名。`total` 优先取 `size`；`size` 缺失时退回 `resolveContextWindow()`，且此时**不要**把 `used` 当占用率（见 P0-2 的口径）。

**轮前 `used:0` 的处理规则（已实测，§8 第 2 项）**：`used:0` 只在**会话首轮**出现一次，出现在 `session/prompt` 发出后约 5ms、任何 `agent_message_chunk` 之前；后续轮次不再发；`session/load` 恢复会话时**不发 0，直接发真实占用**（实测 `used=12136`）。因此规则定为：**无条件丢弃 `used === 0` 的帧**。理由：`0` 在已测的两种到达路径里都只表示"还没有请求"，从不表示"用了 0 token"；而若未来某轮真的回到 0，历史页会在下一帧到达时纠正，不会永久停在 0。

验收（选项 A）：
- `agy-resident-acp.test.ts` 现有断言 `frame.status === 'usage'` 保留，新增断言：同样的帧同时产生一条 `text === 'token_budget'`；
- 新增断言：`used === 0` 的 `usage_update` **不产生**任何 `token_budget` 帧（由归一化层丢弃，而不是靠前端去重）；
- `used > 0` 的帧，其 `tokenBudget.used` 必须等于同轮 `session/prompt` 结果里的 `usage.totalTokens`（§8 第 1 项已五次对齐）；
- 真实页面：跑一轮后 chip 从历史值切到 ~12K–49K 区间，且不会闪 0；
- `tokenBudgetSessionScope.test.tsx` 加 agy 一例：非当前会话的 budget 不覆盖当前会话。

### P1 修 D3：把桩换成真实读取，或让 UI 诚实说"未采集"

P0-2 完成后 `agy.provider.ts:40` 的桩应改为委托给新的读取器；同时 `provider-capabilities.service.ts:474` 的 `supportsTokenUsage` 改 `true`，**并让客户端真的读它**——在没有读数的 provider 上，chip 应当显示 `—`（带 `title` 说明本 provider 尚未采集），而不是显示一个用错口径的数字。

验收：能力为 false 的 provider 上，chip 不渲染数字；`TokenUsageSummary` 加一例单测，断言 `usage === {unsupported:true}` 时不出现 `0`。

### P2 收敛口径

- `TokenUsageSummary.tsx:107` 的 `scope` 推导允许 `null`（表示“这是测量值”）。agy 归一化后 `contextOccupancy.used` 存在，chip 会显示 `49K` 且无 scope 后缀（`48,999` → `formatTokenCount` 的 `≥10K` 档）；这是对的，但需要一条测试把它与 Claude 的行为钉在一起，避免将来有人给 agy 单独开分支。
- `cost-view.ts:15` 增 `agy` 行（`COST_ACCOUNTING_NOTES`，当前只有 claude/cursor/codex/opencode），逐字写明：agy 的转录把 `input_tokens` 与 `cache_read_tokens` **分开**报，本解析器已把后者折进前者，因此面板里的 input 是整段 prompt。
- **不要把 `usage_update.size` 写死成 `1_048_576`**：§8 第 3 项实测它是**每模型**的（`v4.1flash`/`v4pro`/`gpt-6-sol` = `200,000`；`gemini-4-hydrogen`/`gemini-4-neon` = `1,048,576`）。把这个读数引用到窗口解析处作注释，并让代码从帧里读（详见 P0-2）。

---

## 6. 验证计划

后端改动（P0-1、P0-2、P1）按仓库测试纪律单文件跑，不发起全量 fan-out：

```
npx tsx --tsconfig server/tsconfig.json --test server/modules/commands/tests/commands.test.ts
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-token-usage.test.ts
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts
```

三项已量完的结论必须逐条落成断言（否则下次改动会重新打开它们）：

| 实测结论 | 落成的断言 |
| --- | --- |
| `used = input + cache_read + output` | `contextOccupancy.used === lastRequest.inputTokens + lastRequest.outputTokens` |
| 窗口随模型变化 | `contextOccupancy.total === 200_000`（样本会话，`v4.1flash`）；另一例 `gemini-4-hydrogen` 为 `1_048_576` |
| `used === 0` 不产生 live 帧 | 归一化输出里 `used === 0` 时**没有** `text === 'token_budget'` |
| 无读数不得表现为 0 | `usage === {unsupported:true}` 时 chip 渲染 `—` 而不是 `0` |

前端改动按 `AGENTS.md` 的 UI DoD 两条走：

1. 在隔离实例的真实页面上，用 **`chrome-devtools` MCP**（不是一次性 Playwright 脚本）亲手点一遍 chip 与 `/cost`，截图存 `tmp/` 并在任务里贴出；
2. 跑 `node scripts/ui-scenario.mjs <scenario.json> --base-url http://127.0.0.1:3157 --auth-token "$(cat tmp/ii-token-audit/auth-token)" --project quay --session <session> --out tmp/<dir>`，贴 JSON 报告与检查点截图。`/cost` 面板已经有 `data-cost-label`/`data-cost-value`/`data-testid="cost-panel"` 这套语义面（`CostContent.tsx:185-233`），场景可直接断言行长与值，不需要匹配译文。
3. chip 验收：显示 `49K`（不是 `614`、不是 `0`）、无 scope 后缀、且轮开始时**不闪 0**（§8 第 2 项已定规则）。

---

## 7. 边界与非目标

- 不改 `ProviderTokenUsageCounts` / `ProviderTokenUsageReading` 的形状：本方案认为问题在 reader 的归一化，不在契约。
- 不为 agy 单独开前端分支：provider 差异继续保持"数据驱动"（`TokenUsageSummary` 现有选择链已足够）。
- 不改生产库、不重启生产服务：全部读数来自隔离实例。
- 不把"读不到"包装成 0：任何无读数的场景都必须能表达为 `unsupported` + 可读说明。

---

## 8. 三项实测（原"未定论"，已全部量完）

原稿把三项留作"P1 之前必须先量一次"的开放问题。本节是量完后的结论，测量脚本与原始日志在 `docs/evidence/agy-token-usage/probe.mjs`、`probe2.mjs`、`probe3.mjs` 与 `05-*.jsonl` … `10-*.jsonl`。

**测量环境**：`agy 1.5.28`（fixture 记录的是 `1.5.25`，存在版本差）、`node v24.21.0`、cwd `/tmp`。方法是用 ACP stdio 直接驱动 `agy acp --dangerously-skip-permissions`，逐帧打时间戳落盘（`fs.appendFileSync`，崩溃也留日志）。

### 8.1 `usage_update.used` 的口径 = `input + cache_read + output`（= `totalTokens`）

五次独立对齐（五个不同轮次），每次都是在同一轮的 `session/prompt` 结果上做对账：

| 模型 | `used`（帧） | `result.usage` | 对齐式 |
| --- | --- | --- | --- |
| `v4.1flash` | 11,686 | in 11,683 / cache 0 / out 3 | 11,683 + 0 + 3 = **11,686** |
| `v4.1flash` | 12,164 | in 12,158 / cache 0 / out 6 | 12,158 + 0 + 6 = **12,164** |
| `v4.1flash` | 12,241 | in 203 / cache 12,032 / out 6 | 203 + 12,032 + 6 = **12,241** |
| `v4pro` | 11,290 | in 8,982 / cache 2,304 / out 4 | 8,982 + 2,304 + 4 = **11,290** |
| `gpt-6-sol` | 14,590 | in 14,584 / cache 0 / out 6 | 14,584 + 0 + 6 = **14,590** |

同一条式子在 fixture 会话（`gemini-4-hydrogen-high`）上也成立：`12,108 + 0 + 28 = 12,136`。

结论：`used` **既不是**纯 prompt，**也不是**某个含 system/skill 注入的第三种算法，就是 `inputTokens + cachedReadTokens + outputTokens`，与结果里的 `totalTokens` 逐位相等。这消掉了原稿"需要做一次对账"的不确定性，并给 P0-2 的 `contextOccupancy.used` 一个可断言的等式（见 §5 P0-2 验收）。

### 8.2 轮前 `used:0` 的传播面：只在会话首轮出现一次，且 `session/load` 不发 0

同一进程内连跑三轮（`08-acp-zeroframe-timing.jsonl`），时序如下：

```
179ms  >>>  session/prompt  (turn1, id=4)
184ms  NOTIF usage_update  used=0     size=200000     ← 首轮，prompt 之后 5ms
1388ms NOTIF agent_message_chunk 'ACP_OK'
1448ms NOTIF usage_update  used=11288 size=200000
1452ms >>>  session/prompt  (turn2, id=6)
2886ms NOTIF agent_message_chunk 'ACP_OK'
2969ms NOTIF usage_update  used=12068 size=200000     ← 次轮无 0
2971ms >>>  session/prompt  (turn3, id=8)
4454ms NOTIF agent_message_chunk 'ACP_OK'
4537ms NOTIF usage_update  used=12132 size=200000     ← 三轮仍无 0
```

三点结论：
1. `used:0` 出现在 `session/prompt` **之后**（+5ms）、任何 `agent_message_chunk` **之前**。它不是"轮前"帧，而是"本轮尚无读数"的占位帧。
2. 它**只在会话第一轮出现一次**；同一会话的第 2、3 轮都不再发。
3. **`session/load`（恢复已有会话）不发 0**：`09-acp-session-load-resume.jsonl` 里 `session/load` 直接收到 `usage_update used=12136 size=200000`，即历史真实占用。所以"恢复会话会让 chip 先闪 0"这个担心不成立。

由此定下 P1 的规则（已写进 §5 P1）：**无条件丢弃 `used === 0`**。它在这两条已测到达路径里都只表示"还没有请求"，从不表示"用了 0 token"。

### 8.3 窗口容量随模型变化，**不能**写常量

`session/set_model` + 一轮 prompt，逐模型读 `usage_update.size`：

| 模型 | `size` | 备注 |
| --- | --- | --- |
| `v4.1flash` | **200,000** | 三次独立进程一致 |
| `v4.1flash-tc` | **200,000** | |
| `v4pro` | **200,000** | |
| `gpt-6-sol` | **200,000** | |
| `gemini-4-hydrogen` | **1,048,576** | 与 fixture 的 1048576 一致 |
| `gemini-4-neon` | **1,048,576** | |

两种窗口，相差 5.24 倍。**因此 `contextOccupancy.total` 必须读 `usage_update.size`，不能写常量**；写死任何一个值都会让另一半模型显示错误的占用率。

对对象会话的直接影响：`32f3bea4-…` 的 506 个 step **全部**是 `v4.1flash`，所以它的真实窗口是 **200,000**，`contextOccupancy` 应为 `48,999 / 200,000 ≈ 24.5%`。原稿 §5 P0-2 写的"窗口取 1,048,576"是错的，已改正。

**顺带发现（不属于本提案但必须记录）**：`server/modules/providers/list/agy/host/agy-builtin-models.ts` 的 `AGY_PREDEFINED_MODELS` 回退表已经过期——它列的是 `gemini-4-hydrogen-high` / `-xhigh` / `-medium` / `-low`，而 `agy 1.5.28` 的 `agy models` 只提供 `gemini-4-hydrogen`（Medium）与 `gemini-4-neon`（High）；`session/set_model` 对 `gemini-4-hydrogen-high` 与 `-low` 直接回 `-32602 Unknown model ID`（`10-acp-set-model-rejects-builtin.jsonl`）。该常量只有在 CLI 缺失/超时时才会用到，但一旦用到就会把一个必然被拒的 id 交给 `set_model`。已单独立案：`tasks/gap-agy-builtin-model-catalog-stale.md`，本提案只记录、不复述修法。当次 `agy models` 的原始捕获在 `docs/evidence/agy-models-catalog/agy-models-1.5.28.txt`，与同机 `session/new` 回带的 `availableModels` 逐行同序同集合（21 行），这也是那条任务能拿 `set_model` 的拒绝当权威读数依据的原因。

### 8.4 与 `DEFAULT_CONTEXT_WINDOW = 160_000` 的关系

`resolveContextWindow()`（`launch-spec.service.ts:2-20`）的兜底是 `160_000`，那是 **Claude 侧**的口径，与 agy 的 `200,000` / `1,048,576` 都不是一个数。本提案不改这个常量（它是共享的、被 Claude 路径依赖），而是让 **agy 的 reader 自己**产出 `contextOccupancy.total`，来源优先级为：`usage_update.size`（实时帧）→ 模型目录中的窗口（若未来有）→ `resolveContextWindow()` 兜底。当三者都没有时，`contextOccupancy.total` 为 `undefined`，UI 只显示 `used` 而不编造占用率。
