# Decision — thinking.display 三臂网关探针

任务：`gap-claude-thinking-display-updates-gateway-probe`
网关：`http://127.0.0.1:26510/`（LiteLLM `lhfcl/litellm-port:1.113.2`，响应缓存开启：redis, namespace `litellm-cache`, TTL 600s）
模型：`gpt-6.1-sol`
探针：`experiments/thinking-display-updates-probe.mjs`
读数：`readings.json`；原始 SSE：`updates.sse.txt` / `summarized.sse.txt` / `omitted.sse.txt`

## 结论（决策矩阵第 2 支）

**A、B 都返回 thinking 块，`display: summarized` 没有减少块数；块数来源在网关/上游翻译层，不在 `display` 开关。**

- A 臂（`display: "updates"`）冷启动样本：**2 块 / 88 字符**、**1 块 / 101 字符**（块数范围 1–2，字符 88–101）。
- B 臂（`display: "summarized"`）冷启动样本：**2 块 / 212 字符**、**1 块 / 104 字符**（块数范围 1–2，字符 104–212）。
  B 没有出现 ≤1 块的系统性下降；A、B 的块数分布相同（2、1）。
- C 臂（完全不发送 `thinking` 字段）：**0 块 / 0 字符**（两次都是 0）。
- A/B 字符数对比：A 冷样本 88–101，B 冷样本 104–212；差异是单次运行的自然波动，不是 `summarized` 带来的块数减少——B 的两条冷样本里块数与 A 一一对应（各一次 2 块、一次 1 块）。

**放大倍数未被复现。** 目标会话每个 assistant message 是 14 块和 20 块；本次 A 臂冷样本只有 1–2 块。因此本任务**不声称**复现了目标会话的 14/20 多块形态，只确认：`display` 不是块数来源；`summarized` 不是减少块数的杠杆；不发送 `thinking` 可以归零（C），但那等于关闭 thinking 展示。

**P0 关系。** 由于 `display: summarized` 不能减少块数，`gap-claude-thinking-update-bursts-one-group` 的**连续 burst 分组仍是 app 侧唯一可行杠杆**。本任务不立「切换 display」实现任务；两任务保持 separate。

## 逐次读数

| 臂 | run | cacheControl | HTTP | thinking 块数 | 每块字符 | 总字符 | durationMs | output tokens | stop_reason |
|---|---|---|---|---|---|---|---|---|---|
| updates | 1 | default | 200 | 2 | [55,33] | 88 | 46156 | 2504 | end_turn |
| updates | 2 | default | 200 | 2 | [55,33] | 88 | 89 | 2504 | end_turn |
| updates | 3 | no-cache,no-store | 200 | 1 | [101] | 101 | 36797 | 1980 | end_turn |
| summarized | 1 | default | 200 | 2 | [55,33] | 88 | 77 | 2504 | end_turn |
| summarized | 2 | default | 200 | 2 | [55,33] | 88 | 58 | 2504 | end_turn |
| summarized | 3 | no-cache,no-store | 200 | 2 | [114,98] | 212 | 48460 | 2610 | end_turn |
| summarized | 4 | no-cache,no-store | 200 | 1 | [104] | 104 | 42659 | 2306 | end_turn |
| omitted | 1 | default | 200 | 0 | [] | 0 | 35481 | 1881 | end_turn |
| omitted | 2 | default | 200 | 0 | [] | 0 | 71 | 1881 | end_turn |

### 网关缓存观察（已计入读数）

`updates` 的 run 2 与 `summarized` 的 run 1/2 都在 58–89ms 内返回，且内容与 `updates` 的冷启动 run 1 逐字相同（同为 2504 output tokens、88 字符、块长 [55,33]）。这说明 LiteLLM 的响应缓存键**不含 `thinking.display`**：改变 `updates`/`summarized` 命中了同一条缓存。为得到真正的上游样本，后续运行加上 LiteLLM 的单请求缓存指令 `{"no-cache": true, "no-store": true}`；因此 `summarized` 有 4 条请求记录（前两条是缓存命中，后两条是真实冷样本）。

## 源码级定位（LiteLLM 侧翻译）

容器内源码（只读）：

`/app/.venv/lib/python3.13/site-packages/litellm/llms/anthropic/messages/utils.py:418-427`

```python
def requested_reasoning_summary(thinking: Mapping[str, object]) -> str | None:
    if thinking.get("type") == "disabled":
        return None
    summary: Final = thinking.get("summary")
    if isinstance(summary, str):
        return summary
    display: Final = thinking.get("display")
    if display is not None:
        return None if display == "omitted" else "auto"
    return "auto" if thinking.get("type") == "between_tools" else None
```

关键点：任何非 `omitted` 的 `display`（包括 `updates` 和 `summarized`）都映射为同一个上游 `summary: "auto"`。因此 A 与 B 在网关看来是同一个请求，这也解释了逐次读数与缓存命中。

每条上游 reasoning item 变成一个 Anthropic thinking 块：

`/app/.venv/lib/python3.13/site-packages/litellm/litellm_core_utils/prompt_templates/reasoning_utils.py:130-149`

```python
def thinking_block_from_reasoning_item(
    item: object,
) -> ChatCompletionThinkingBlock | ChatCompletionRedactedThinkingBlock | None:
    """... `encrypted_content` rides the same `litellm_encrypted_reasoning:` signature ...
    A summary becomes thinking text. Bytes with no summary become `redacted_thinking` ..."""
    ...
    signature: Final = encrypted_reasoning_signature(encrypted_content)
    text: Final = _reasoning_item_summary_text(mapping)
    if not text:
        return ChatCompletionRedactedThinkingBlock(type="redacted_thinking", data=signature)
    return ChatCompletionThinkingBlock(type="thinking", thinking=text, signature=signature)
```

同一文件 `:63` 定义 `ENCRYPTED_REASONING_SIGNATURE_PREFIX = "litellm_encrypted_reasoning:"`；`:100` 用 `"\n\n"` 作为 summary 段之间的分隔符——这与目标会话和本次 probe 中每个 thinking 块的 `**标题**\n\n**标题**` 形状一致。

本次 probe 的 `updates.sse.txt` 中可直接看到 `signature_delta` 与 `"signature": "litellm_encrypted_reasoning:..."`，与目标会话 transcript 的签名前缀相同。因此「LiteLLM 把上游 reasoning 逐条翻译成 thinking content block」从强推断升级为**源码级结论**。

## 与真实会话的形状对照（AC4）

目标会话：`0cf28da9-7f44-4a8d-992a-63035d6b3c07` → provider session `e810facd-84d0-474b-aaf8-8d4fca630fcd`，transcript `/home/yale/.claude/projects/-data-home-yale-work-claudecodeui/e810facd-84d0-474b-aaf8-8d4fca630fcd.jsonl`。

- **第 686 行** 起，`message.id = msg_4221fab7-a55d-4fe2-88a4-8496b8d7fc30` 的连续 assistant 记录共 **14 个 thinking 块**（686–699），第 700 行是 `redacted_thinking`。
- **第 713 行** 起，`message.id = msg_4f4a75bb-189c-44f7-9490-03964fada2d3` 共 **20 个 thinking 块**（713–732）。
- 14 块的长度：`[99,54,90,66,95,60,95,89,95,92,48,55,82,60]`（48–99 字符，每块 2–3 个加粗标题）。
- 20 块的长度：`[86,92,66,80,57,85,88,93,89,98,91,100,86,54,28,83,55,89,97,91]`（28–100 字符，每块 1–3 个加粗标题）。

逐字引用（transcript 原块）：

- 第 686 行：`**Configuring the message guard**\n\n**Checking message limits**\n\n**Preparing delivery verification**`（99 字符，3 个加粗标题）
- 第 687 行：`**Limiting message sends**\n\n**Preparing the receiver**`（54 字符，2 个加粗标题）
- 第 688 行：`**Inspecting response events**\n\n**Writing trial harness**\n\n**Adding process-group limits**`（90 字符，3 个加粗标题）
- 第 713 行：`**Building the trial guard**\n\n**Preparing first test batch**\n\n**Building event guard**`（86 字符，3 个加粗标题）

probe A 臂逐字块（冷样本）：

- run 1 块 1（55 字符，3 个加粗标题）：`**我先梳理迁移步骤与回滚依赖**\n\n**我正逐步核对迁移失败信号**\n\n**我先核对 CI 架构差异门禁**`
- run 1 块 2（33 字符，1 个加粗标题）：`**Ranking index-migration risks**`
- run 3 块 1（101 字符，3 个加粗标题）：`**Reviewing migration risks**\n\n**Mapping migration dependencies**\n\n**Preparing migration risk table**`

### 一致与不一致

- **一致（块内风格）**：每块都是 1–3 个加粗小标题、`**标题**\n\n**标题**` 结构，块长量级落在 19–109 字符（probe A：33/55/101；目标：28–100）。
- **不一致（放大倍数）**：目标会话每个 message 14/20 块；probe A 每次只有 1–2 块。probe 的任务规模、上下文长度与目标会话（长对话 + 多次 "resume from where it stopped"）不同，**没有复现 14/20 的块数**。因此本任务不宣布「已复现目标现象」，只使用 probe 回答「display 开关能否减少块数」这个问题。
- 结论不受放大倍数不一致影响：A/B 在同一 probe 内块数分布相同（各一次 2 块、一次 1 块），C 恒为 0；源码也显示 `updates` 与 `summarized` 映射到同一个上游 summary 参数。

## 预算与凭据

- 推理请求：**9 次**（updates 3 + summarized 4 + omitted 2），等于预算上限 `3 臂 × 3 次 = 9`，未超预算。
  - summarized 多出的一次是因为前两条是缓存命中（与 updates 冷样本逐字相同），需要两条真实冷样本才能比较。
- 非推理请求：1 次 `POST /v1/messages/count_tokens`，用于估算输入 token（357 tokens/请求；9 次 ≈ 3,213 输入 token）。
- 输出 token 合计：**20,674**（读数逐条记录在 `readings.json` 的 `outputTokens`）。
- 费用：网关未提供 `gpt-6.1-sol` 的每 token 费率，故不编造美元数；以 `outputTokens` 作为成本基数，`readings.json` 的 `costEstimate` 为 `null`。
- 凭据只在进程内从环境读取；未写日志、未写 evidence、未打印。evidence 目录密钥模式扫描结果：**0 命中**（见任务 Evidence 段）。

## 产物与复现

- `experiments/thinking-display-updates-probe.mjs`：默认三臂各 2 次；`--fresh` 强制真实上游样本；`--append` 合并进既有 readings；`--count-tokens` 估算输入 token。
- 复现命令（在仓库根）：`node experiments/thinking-display-updates-probe.mjs`
- 本文件与 `readings.json`、三份 `*.sse.txt` 均落在 `docs/evidence/thinking-display-updates-gateway-probe/`。

## 决策

1. **不改产品代码、不改上游 `thinking.display`**：`summarized` 与 `updates` 等价，切换没有收益。
2. **不静默省略 `thinking`**：C 臂证明省略可归零，但那会关闭 thinking 展示；是否接受是产品决策，不在本任务范围。
3. **P0 `gap-claude-thinking-update-bursts-one-group` 继续作为 app 侧唯一杠杆**：连续 thinking burst 在展示层折成一组，不依赖上游 `display` 行为。
4. 若未来网关改变 `display` 语义（例如 LiteLLM 让 `summarized` 真正减少 summary 条数），用本目录脚本重跑三臂即可复核。
