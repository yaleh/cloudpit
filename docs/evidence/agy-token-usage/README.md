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
