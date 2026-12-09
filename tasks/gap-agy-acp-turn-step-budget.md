---
id: gap-agy-acp-turn-step-budget
title: 压 agy 每回合 step 数：实测 76–347 step / 中位 184、25–187 次工具调用、11 次
  compaction，用可重算的脚本量出并真降中位数
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

先把边界说清：**600 s 墙已经不存在**。`e72cce953`（本会话落地）把 `session/prompt` 的固定窗口换成「空闲看门狗 + 绝对上限」：每次 `session/update` 重置 120 s 空闲窗口，另加 2 h 上限；`DEFAULT_AGY_ACP_PROMPT_IDLE_TIMEOUT_MS = 2 * 60_000` 与 `DEFAULT_AGY_ACP_PROMPT_CEILING_MS = 2 * 60 * 60_000` 已在 `agy-acp-client.ts` 就位，`agy-acp-prompt-watchdog.test.ts` 已绿。本条任务**不是**再修超时，而是修把回合推到 10 分钟的那台放大器：每回合的 step 数与工具调用数。

立案时基线（2026-12-09 07:55，从本会话 `transcript.jsonl` 直算，脚本见下条 AC）：14 个回合，`steps` 76–347（中位数 **184**），工具调用 25–187（中位数 **90**），合计 2 608 step / 1 354 次工具调用，其中 **11** 次 compaction，峰值输入 token **100 093**（T14），6 个回合以 `session/cancel` 收场，切断时 64 个 step 停在 `RUNNING`。逐回合读数：

| 回合 | step | 工具 | compaction | cancel | err | 峰值输入 | 最大步间隔 |
|---|---|---|---|---|---|---|---|
| T1 | 76 | 38 | 0 | 0 | 0 | 17 522 | 7 s |
| T2 | 145 | 76 | 1 | 1 | 0 | 74 334 | 40 s |
| T3 | 100 | 62 | 0 | 0 | 0 | 43 863 | 64 s |
| T4 | 232 | 132 | 2 | 0 | 1 | 86 114 | 45 s |
| T5 | 232 | 121 | 1 | 0 | 5 | 78 005 | 29 s |
| T6 | 152 | 83 | 1 | 1 | 0 | 88 795 | 25 s |
| T7 | 197 | 93 | 0 | 1 | 0 | 18 126 | 13 s |
| T8 | 184 | 90 | 1 | 1 | 0 | 94 866 | 31 s |
| T9 | 174 | 84 | 1 | 0 | 0 | 82 862 | 31 s |
| T10 | 218 | 102 | 0 | 1 | 0 | 87 085 | 31 s |
| T11 | 345 | 177 | 2 | 1 | 3 | 89 709 | 32 s |
| T12 | 52 | 25 | 0 | 0 | 1 | 3 715 | 16 s |
| T13 | 347 | 187 | 1 | 1 | 0 | 78 426 | 49 s |
| T14 | 154 | 84 | 1 | 0 | 3 | 100 093 | 50 s |

同一仓库的 Claude Code 会话（`bc0c99b6-7e53-4f1e-b16d-a30d94a4f208`）：53 回合、中位 4.1 min、最长 163.7 min、15 个回合超过 10 min——它能跑完，不是因为它更聪明，而是它不在 10 分钟处被砍。反过来，cloudpit 这边每回合都把 10 分钟填满，于是「用户看到的」就是「每次都要再说一句继续」。

关键旁证：最大步间隔只有 13–64 s（重启那一回合 49 s）。也就是说没有任何一个回合是「静默挂死」；每一分钟都有实际进展。把回合推墙的是**步子数量**，不是等得久。

放大器识别（同一次量测）：
1. **单命令成步**。大量 step 是为一条 `run_command` 而开，而同一句话里的几条命令本来可以并发；也有大量 `read_file` 重读已在上下文里的文件。
2. **compaction 自身吃预算**。11 次 compaction，峰值输入到 100 k；compaction 的回合里 step 数普遍更高（T4 232、T11 345）。
3. **工具调用报错白跑**。本会话 19 次 error/invalid，其中 6 次是参数名拼错（`ToolSummary` / `Command` / `command` / `toolSummaryX` / `removed`）、6 次是 `edit_file` 目标问题。这一条由 `gap-agent-tool-call-prevalidation` 单独接住，**不在本条重复**。

交付物两件，都必须可量：
1. 一个确定性仪器 `scripts/agy-turn-metrics.mjs`，从 agy 的 transcript JSONL（记录带 `step_index` / `type` / `status` / `created_at` / `input_tokens`）算出每回合 `{steps, toolCalls, compactions, peakInputTokens, runningAtEnd, maxStepGapMs}` 与全局中位数，`--json` 可机读。它把上面这张表变成可重算的东西，而不是一次人工 grep。
2. 真的把中位数压下来，并把做法写成 agy 下一回合能读到的一份交接（`AGENTS.md` 新增一节）。

已知开放问题（不预设结论）：agy 是否真的把仓库根的 `AGENTS.md` 注入上下文，**尚未直接量过**。`strings` 在 agy 二进制里能搜到 `AGENTS.md` 与 `GEMINI.md`，但注入格式与时机未测。因此本条的交接节以「写进 `AGENTS.md` 并在下一回合观察是否被遵守」为验收，而不是假定它一定生效；若实测发现 agy 根本不读它，就把交接改到它真读的通道（并把该通道名记进 Evidence）——不得不了了之。

去重读数（立案时）：open（todo/ready）任务里 `step 数` / `compaction` / `transcript.*metric` 均 **0** 命中。与 `gap-agy-acp-timeout-diagnostics` 的机制不同（那条只加错误体字段，不碰 `AGENTS.md`，也不改回合形状），与 `gap-agent-tool-call-prevalidation` 的机制也不同（那条只管提交前报错）。三者判 **separate**。本条与 `gap-agent-tool-call-prevalidation` 共享 `AGENTS.md` 一个文件，调度器会把两者串行化；这是可接受的代价（三个机制各自独立验收），不是合并理由。

## AC

- [ ] `node scripts/agy-turn-metrics.mjs --transcript <本会话 transcript.jsonl> --json` 输出的 14 个回合读数与本任务上表的 `steps` / `toolCalls` / `compactions` / `peakInputTokens` 逐项相等（差异为 0），并把两段读数并列贴进 Evidence。
- [ ] 同一 transcript 连跑两次，`--json` 输出逐字节相同（无时间戳、无 Map 顺序抖动）；`--transcript` 不存在时退出码非 0 且提示写明路径。
- [ ] `node --test scripts/agy-turn-metrics.test.mjs` 退出 **0**：用手写的 3 回合固定 fixture（含 1 次 compaction、1 个 `RUNNING`、1 个 `CANCELED`）断言每个字段的精确数值，另加一条「空 transcript」与一条「只有 USER_INPUT 无后续记录」的边界臂。
- [ ] `npm run test:scripts` 退出 **0**（新文件被 `scripts/**/*.test.mjs` 毛匹配到，`list-script-tests.mjs` 打印的计数比立案时多 1）。
- [ ] `AGENTS.md` 新增一节，标题含「工具调用批量合并」与「不重读已在上下文的文件」两个要点；`npm run lint` 退出 **0**；文件行数从 26 行变为预期值（把 `wc -l` 前后读数贴进 Evidence）。
- [ ] 连续 5 个真实回合的 `steps` 中位数低于 **184**（立案时基线），且这 5 个回合的 `toolCalls` 中位数不高于 90（不允许用「把活干少」换数字：同 5 回合的 `git diff --stat` 合计行数不低于立案前后续 5 回合的实际改动量）；两组读数（改前 / 改后）都贴进 Evidence。
- [ ] `npm run typecheck` 退出 **0**（若脚本入 `scripts/tsconfig.json` 管辖范围）。

## DoD

拿新脚本量一次立案前基线（就是上表），改完再量一次同样口径的 5 个回合，两个读数表并列写进 Evidence 并标出中位数变化；`AGENTS.md` 新增的那一节要有「下一回合确实按它做」的 transcript 片段（例如一回合内多条独立命令被合成一次调用、或者没有再重读已在上下文里的文件），而不是只有一句规则文本。若 agy 实际不读 `AGENTS.md`，Evidence 必须给出实测的注入通道名与该通道里同一节规则的生效片段。只交脚本或只改文档都不算完成。

## Touches

- `scripts/agy-turn-metrics.mjs` (new)（新：从 transcript JSONL 算每回合 step / 工具调用 / compaction / 峰值输入 / 切断时 RUNNING / 最大步间隔，`--json`）
- `scripts/agy-turn-metrics.test.mjs` (new)（新：`node --test` 判据，固定 fixture + 两条边界臂）
- `scripts/fixtures/agy-turn-metrics.sample.jsonl` (new)（新：3 回合手写 fixture，含 compaction / RUNNING / CANCELED 各一）
- `AGENTS.md` （新增「回合形状：批量合并工具调用、不重读已在上下文的文件」一节；与 `gap-agent-tool-call-prevalidation` 共享此文件，调度器会串行化两条任务）
- `tasks/gap-agy-acp-turn-step-budget.md` （自触）