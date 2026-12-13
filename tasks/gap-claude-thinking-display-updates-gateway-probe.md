---
id: gap-claude-thinking-display-updates-gateway-probe
title: 确认 gpt-6.1-sol 的 thinking 多块来自 display=updates 还是 LiteLLM 翻译：对
  127.0.0.1:26510 同 prompt 跑 updates/summarized/omitted 三臂，数 thinking block
  数与字符数并留证
status: ready
labels:
  - gap
  - experiment
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**待确认的问题（只读归因）。** 会话 `0cf28da9-7f44-4a8d-992a-63035d6b3c07` 的 thinking 多块现象，目前有两条候选原因，尚未用网关实测区分：

1. 请求参数 `thinking: { type: "adaptive", display: "updates" }` 让上游按 update 返回推理摘要；
2. 本地 LiteLLM（`ANTHROPIC_BASE_URL=http://127.0.0.1:26510/`，模型 `gpt-6.1-sol`）把上游 reasoning summary 逐条翻译成 Anthropic `thinking` content block。

**已有证据。** 每个 thinking block 的 signature 都是 `litellm_encrypted_reasoning:...`；同一 assistant `message.id` 下出现 14 个和 20 个 thinking block（transcript 第 686、713 行），每个只有 1–3 个加粗小标题、19–109 字符；相邻 block 的 `overlap>=12` 为 0。请求的 beta 列表含 `thinking-display-updates-2026-08-18`。本机搜索未找到 LiteLLM 侧翻译源码，所以「LiteLLM 逐条翻译」仍是强推断，不是源码级结论。

**方法（本任务只做探针，不改产品代码）。** 写一个只读 probe，对 `127.0.0.1:26510` 的 Anthropic 兼容 `/v1/messages` 发**同一** prompt / tools / max_tokens，只改 `thinking`：

| 臂 | thinking 参数 | 期望读数 |
|---|---|---|
| A | `{type:"adaptive", display:"updates"}` | 多块、短块（与目标会话同形状） |
| B | `{type:"adaptive", display:"summarized"}` | 1 块或显著更少 |
| C | `{type:"adaptive", display:"omitted"}` 或省略 thinking | 0 块 |

每臂重复 2–3 次，流式解析 SSE，统计 `content_block_start.type === "thinking"` 的块数、每块 `thinking_delta` 字符数、总字符数、响应状态、耗时；同时保存原始 SSE 片段。API key 只从既有模型配置在进程内读取，**不写日志、不写 evidence、不打印**。

**决策矩阵（写进 evidence）。**

- A 多 / B ≤1 / C 0 ⇒ 来源是 `display` 开关；给出「对 customEndpoint 模型设置 `thinking.display='summarized'`（或省略）」的具体改动建议，并另立实现任务。
- A、B 都多 ⇒ `summarized` 不能救；来源在 LiteLLM/上游翻译层，P0 的连续 burst 分组仍是 app 侧唯一可行杠杆。
- C 也非 0 ⇒ 请求参数没有生效或被网关改写；记录实际 wire 行为与网关版本，交网关侧处理。
- 若三臂都返回相同块数 ⇒ probe 形状不对（例如网关不认 Anthropic thinking 参数），先修 probe 再判定，不得强行归因。

**明确不做。** ⛔ 不改产品代码、不改 P0 UI；⛔ 不做模型可靠性/质量排名；⛔ 不静默换其他模型；⛔ 不把 API key 或 Authorization 头写进任何 evidence；⛔ 不无限重试，三臂各 2–3 次即停。

**与 P0 的关系。** P0 `gap-claude-thinking-update-bursts-one-group` 是展示层分组，不依赖本任务的结论；本任务只决定「上游 display 开关是否也能减少块数」，两者 separate，不合并。

## AC

- [x] **AC1（三臂 probe 真实跑通）** 新增 `experiments/thinking-display-updates-probe.mjs`，对真实网关 `127.0.0.1:26510` 以同一 prompt / tools / max_tokens 依次跑 A/B/C 三臂，每臂至少 2 次；流式解析 SSE 并在 `docs/evidence/thinking-display-updates-gateway-probe/readings.json` 写出每臂每次的 `status`、`thinkingBlockCount`、`thinkingLengths`、`thinkingCharsTotal`、`durationMs`、`model`、`display`。判据：`node experiments/thinking-display-updates-probe.mjs` **退出码 0**，readings.json 可被 JSON 解析且三臂各有 ≥2 条记录。
- [x] **AC2（证据不含密钥）** 对 evidence 目录做 `grep -rE 'sk-|Authorization|api[_-]?key|Bearer' docs/evidence/thinking-display-updates-gateway-probe/`，命中数 = **0**；同时脚本源码中不得出现硬编码 key。判据：该 grep **退出码 1（无命中）**，并在 Evidence 贴出命令与退出码。
- [x] **AC3（决策矩阵有读数支撑）** 在 `docs/evidence/thinking-display-updates-gateway-probe/decision.md` 写出三臂的逐次读数表与结论，结论必须落在 Proposal 的四种分支之一；至少给出：A 臂块数范围、B 臂块数范围、C 臂块数、A/B 的字符数对比。⛔ 只写「看起来是 LiteLLM」而不贴数字不算通过。
- [x] **AC4（与真实会话同形状）** 把 probe 的 A 臂块形状与目标会话 transcript 的 14/20 块对齐：同一模型 `gpt-6.1-sol`、块内容为 1–3 个加粗标题、块长落在 19–109 字符量级；在 decision.md 引用 transcript 第 **686**、**713** 行并逐字给出至少 3 个块文本。若 probe 形状与真实会话不一致，必须如实记录不一致之处，不得宣布「已复现」。
- [x] **AC5（范围与预算）** `git diff develop --name-only` 只含 `## Touches` 内文件；脚本记录本次 probe 的请求次数与 token/费用（网关返回的 usage 或估算），总请求数 ≤ 3 臂 × 3 次 = **9**，超预算即停并记录原因。

## DoD

1. **真实网关 probe 已执行，不是纸面方案。** 对 `127.0.0.1:26510` 实际发出 A/B/C 三臂请求，原始 SSE 片段与 `readings.json` 落在 `docs/evidence/thinking-display-updates-gateway-probe/`；用一条命令可复现读数。
2. **归因结论可复核。** `decision.md` 里三臂的块数/字符数/状态逐次列出，结论与 Proposal 的决策矩阵一一对应；若 `summarized` 能显著减少块数，必须给出下一步的具体参数建议（`thinking.display='summarized'` 或省略），并说明是否另立实现任务；若不能，明确写出「P0 连续 burst 分组仍是 app 侧唯一杠杆」。
3. **与真实会话的对照成立或不成立都如实记录。** 目标会话 `0cf28da9…` / provider `e810facd…` 的 14/20 块形状、块长、标题样式与 probe A 臂逐项对照；不一致处写明差异，不得挑选性引用。
4. **密钥零泄漏。** evidence 中无 `sk-` / `Authorization` / `Bearer` / `api_key`；如网关日志含密钥，必须脱敏后再保存。
5. **预算有界。** 记录实际请求次数、token/费用；不超过 9 次请求；失败重试同样计数。
6. **不改产品代码。** probe 与 evidence 之外 `git diff` 为空；本任务不改 `src/` 或 `server/`。

## Evidence

- **AC1**：`node experiments/thinking-display-updates-probe.mjs` → **退出码 0**（A/B/C 各 2 次，6 请求）。随后为绕开网关缓存追加真实冷样本：`--fresh --append --arms=summarized --runs=1`（×2）与 `--fresh --append --arms=updates --runs=1`，均退出码 0。`readings.json` 可解析；最终记录数 **A=3 / B=4 / C=2**，每条含 AC1 要求的七个字段。
- **AC2**：`grep -rE 'sk-|Authorization|api[_-]?key|Bearer' docs/evidence/thinking-display-updates-gateway-probe/` → **退出码 1（无命中）**。脚本源码没有硬编码凭据，只从进程环境读取。
- **AC3**：`decision.md` 有逐次读数表；结论落在决策矩阵**第 2 支**（A、B 均返回 thinking，`summarized` 未减少块数；来源在网关/上游翻译层）。A 冷样本 1–2 块（88–101 字符），B 冷样本 1–2 块（104–212 字符），C 恒 0 块。源码定位：`litellm/llms/anthropic/messages/utils.py:418-427` 把非 `omitted` 的 `display` 一律映射为上游 `summary: "auto"`；`reasoning_utils.py:130-149` 每条上游 reasoning item 生成一个 thinking 块。
- **AC4**：`decision.md` 引用 transcript 第 686、713 行，逐字给出 4 个 transcript 块与 3 个 probe A 块；一致项为 1–3 个加粗标题、块长 33–101（目标 28–100）；**不一致项已如实记录**：目标每个 message 14/20 块，probe A 仅 1–2 块，未宣布「已复现」。
- **AC5**：`git diff develop --name-only` → 6 个文件，全部在 `## Touches` 内；推理请求 **9 次**（= 预算上限 9），输入 token 估算 357/请求（`--count-tokens`，非推理请求），output tokens 合计 **20,674**；网关无该模型费率，`costEstimate` 记为 null。
- **DoD 6**：`git diff develop --name-only | grep -E '^(src|server)/'` → 退出码 1（无产品代码改动）。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只做只读网关探针与 evidence，未改 src/server 架构，无可测的 L_D/L_G 读数

## Touches

- experiments/thinking-display-updates-probe.mjs (new)（新，只读探针）
- docs/evidence/thinking-display-updates-gateway-probe/readings.json (new)（新）
- docs/evidence/thinking-display-updates-gateway-probe/decision.md (new)（新）
- docs/evidence/thinking-display-updates-gateway-probe/updates.sse.txt (new)（新，A 臂原始片段）
- docs/evidence/thinking-display-updates-gateway-probe/summarized.sse.txt (new)（新，B 臂原始片段）
- docs/evidence/thinking-display-updates-gateway-probe/omitted.sse.txt (new)（新，C 臂原始片段）
- tasks/gap-claude-thinking-display-updates-gateway-probe.md（本任务）
