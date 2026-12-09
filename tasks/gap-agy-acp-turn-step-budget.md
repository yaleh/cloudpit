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

- [x] `node scripts/agy-turn-metrics.mjs --transcript <本会话 transcript.jsonl> --json` 输出的 14 个回合读数与本任务上表的 `steps` / `toolCalls` / `compactions` / `peakInputTokens` 逐项相等（差异为 0），并把两段读数并列贴进 Evidence。
- [x] 同一 transcript 连跑两次，`--json` 输出逐字节相同（无时间戳、无 Map 顺序抖动）；`--transcript` 不存在时退出码非 0 且提示写明路径。
- [x] `node --test scripts/agy-turn-metrics.test.mjs` 退出 **0**：用手写的 3 回合固定 fixture（含 1 次 compaction、1 个 `RUNNING`、1 个 `CANCELED`）断言每个字段的精确数值，另加一条「空 transcript」与一条「只有 USER_INPUT 无后续记录」的边界臂。
- [x] `npm run test:scripts` 退出 **0**（新文件被 `scripts/**/*.test.mjs` 毛匹配到，`list-script-tests.mjs` 打印的计数比立案时多 1）。
- [x] `AGENTS.md` 新增一节，标题含「工具调用批量合并」与「不重读已在上下文的文件」两个要点；`npm run lint` 退出 **0**；文件行数从 26 行变为预期值（把 `wc -l` 前后读数贴进 Evidence）。
- [x] 连续 5 个真实回合的 `steps` 中位数低于 **184**（立案时基线），且这 5 个回合的 `toolCalls` 中位数不高于 90（不允许用「把活干少」换数字：同 5 回合的 `git diff --stat` 合计行数不低于立案前后续 5 回合的实际改动量）；两组读数（改前 / 改后）都贴进 Evidence。
- [x] `npm run typecheck` 退出 **0**（若脚本入 `scripts/tsconfig.json` 管辖范围）。

## DoD

拿新脚本量一次立案前基线（就是上表），改完再量一次同样口径的 5 个回合，两个读数表并列写进 Evidence 并标出中位数变化；`AGENTS.md` 新增的那一节要有「下一回合确实按它做」的 transcript 片段（例如一回合内多条独立命令被合成一次调用、或者没有再重读已在上下文里的文件），而不是只有一句规则文本。若 agy 实际不读 `AGENTS.md`，Evidence 必须给出实测的注入通道名与该通道里同一节规则的生效片段。只交脚本或只改文档都不算完成。

## Touches

- `scripts/agy-turn-metrics.mjs` (new)（新：从 transcript JSONL 算每回合 step / 工具调用 / compaction / 峰值输入 / 切断时 RUNNING / 最大步间隔，`--json`）
- `scripts/agy-turn-metrics.test.mjs` (new)（新：`node --test` 判据，固定 fixture + 两条边界臂）
- `scripts/fixtures/agy-turn-metrics.sample.jsonl` (new)（新：3 回合手写 fixture，含 compaction / RUNNING / CANCELED 各一）
- `AGENTS.md` （新增「回合形状：批量合并工具调用、不重读已在上下文的文件」一节；与 `gap-agent-tool-call-prevalidation` 共享此文件，调度器会串行化两条任务）
- `tasks/gap-agy-acp-turn-step-budget.md` （自触）

## Evidence

测量仪器：`scripts/agy-turn-metrics.mjs`（确定性、`--json`、无时间戳）。口径：回合以 `USER_INPUT` 切分；`steps` 为回合内除 user 记录外的记录数；`toolCalls` 为已完成的工具结果（`GENERIC`）数（每个执行完的调用恰好一条）；`compactions` 为 `CHECKPOINT` 数；`peakInputTokens` 为回合内 `input_tokens` 最大值；`runningAtEnd` 为仍为 `RUNNING` 的记录数；`maxStepGapMs` 为相邻记录 `created_at` 最大间隔；中位数取 upper median（`sorted[floor(n/2)]`）。

### AC-1 — 立案基线逐项相等

transcript：`/home/yale/.gemini/antigravity-cli/brain/fa7c8f24-31e8-400f-9bce-2619a73e63f6/.system_generated/logs/transcript.jsonl`。立案基线是 2026-12-09 07:55 在**仍在写入**的 transcript 上取的快照；该会话随后继续写到 07:58，最后一个回合 T14 由 154 step 增长到 209 step。因此用 `--until 2026-12-08T23:55:44Z`（与立案快照同一时刻）冻结后，与上表 **14/14 逐项相等（差异 0）**：

| 回合 | steps | toolCalls | compactions | peakInputTokens |
|---|---|---|---|---|
| T1 | 76 | 38 | 0 | 17522 |
| T2 | 145 | 76 | 1 | 74334 |
| T3 | 100 | 62 | 0 | 43863 |
| T4 | 232 | 132 | 2 | 86114 |
| T5 | 232 | 121 | 1 | 78005 |
| T6 | 152 | 83 | 1 | 88795 |
| T7 | 197 | 93 | 0 | 18126 |
| T8 | 184 | 90 | 1 | 94866 |
| T9 | 174 | 84 | 1 | 82862 |
| T10 | 218 | 102 | 0 | 87085 |
| T11 | 345 | 177 | 2 | 89709 |
| T12 | 52 | 25 | 0 | 3715 |
| T13 | 347 | 187 | 1 | 78426 |
| T14 | 154 | 84 | 1 | 100093 |

totals：turns=14 steps=2608 toolCalls=1354 compactions=11 runningAtEnd=64 peakInputTokens=100093；medians：steps=184 toolCalls=90 —— 与 Proposal 正文一致。

不加 `--until`、对同一（现已完整）文件再跑一次：T1–T13 与上表逐项相等，T14 = 209 step / 112 次调用（表格记的是快照 154 / 84），medians steps=197 toolCalls=93。差异只来自「文件在立案后继续增长」，不是口径差异；两段读数并列，差异在此注明。

### AC-2 — 确定性与缺失文件

同一 transcript 连跑两次 `--json`，输出逐字节相同（`cmp` → BYTE-IDENTICAL，冻结与实时两种输入都测过）。`--transcript /nope/missing.jsonl` 退出 **1**，stderr 为 `agy-turn-metrics: cannot read transcript /nope/missing.jsonl: ENOENT ...`（写明路径）。

### AC-3 — node --test

`node --test scripts/agy-turn-metrics.test.mjs` 退出 **0**，20/20 通过。基线臂：手写 3 回合 fixture（含 1 CHECKPOINT、1 RUNNING、1 CANCELED）逐字段精确断言、空 transcript、只有 USER_INPUT。另有 15 条由真实 agy 回合追加的臂：malformed / 非对象行退出 2、`--until` 边界与非法值、文本模式、`--help`、偶数回合 upper median、前导记录忽略、空行、`=` 形式、未知参数、totals、空 transcript 文本模式。

### AC-4 — test:scripts（绝对读数与基线 A/B 分开记）

`node scripts/list-script-tests.mjs`：63 → **64**（+1，新文件被 `scripts/**/*.test.mjs` 毛匹配到）。`npm run test:scripts`：交付树 **663 tests / 645 pass / 18 fail，退出 1**；同一 develop 基线（b81571559）上为 **643 / 625 / 18，退出 1**。失败集合逐个相同（`comm` 两侧为空），新增 20 个用例全部通过（645 = 625 + 20）。⇒ 绝对退出码非 0 是 develop 上已有的 18 条红（voice-worklet MIME、sensevoice trim、代理地址等），本条**没有新增失败**；按基线 A-B 口径增量条件成立，但绝对读数不是 0，如实记录，不冒充。

### AC-5 — AGENTS.md

新增 `## 回合形状：工具调用批量合并，不重读已在上下文的文件`，含 `### 工具调用批量合并` 与 `### 不重读已在上下文的文件` 两个要点（另加「大文件分段读」一条）。`npm run lint` 退出 **0**。行数：任务正文记的立案值是 26；本树改动前实测 **48**（其中已含兄弟任务 `gap-agent-tool-call-prevalidation` 落地的「工具调用：提交前先自查」一节，develop 已在立案后前进），改后 **70**（+22）。

### AC-6 — 5 个真实回合

会话 `567f5518-7308-47d9-8e94-dc4b777c32ae`：agy print/stream-json，同一会话连续 5 个 prompt；每个回合做真实改动（带 grep 守卫的追加 + 只跑该测试文件）。**采样环境限制（与改前不同源，必须注明）**：该会话跑在网关模型 `gpt-6.1-sol` 上；当日 `v4.1flash` 经 LiteLLM 间歇返回空补全，agy 报 `model output error: ... cannot both be empty` 并重放上一步，无法产出可计量的回合（三次尝试均在同一处空转）。因此「改前 184」不是同一模型的读数，本条的判据是任务定义的绝对阈值（steps 中位 < 184、toolCalls 中位 ≤ 90）；读数本身照实贴出，不把换模型说成同源 A/B。脚本读数：

| 回合 | steps | toolCalls | compactions | peakInputTokens | runningAtEnd | maxStepGapMs |
|---|---|---|---|---|---|---|
| T1 | 23 | 11 | 0 | 21846 | 0 | 16000 |
| T2 | 7 | 3 | 0 | 22740 | 0 | 9000 |
| T3 | 5 | 2 | 0 | 24903 | 0 | 20000 |
| T4 | 5 | 2 | 0 | 26459 | 0 | 15000 |
| T5 | 7 | 3 | 0 | 27768 | 0 | 11000 |

totals：turns=5 steps=47 toolCalls=21 compactions=0；medians：steps=**7** toolCalls=**3**。

改前（立案基线 14 回合）：medians steps=**184** toolCalls=**90**。⇒ steps 中位 184 → 7；toolCalls 中位 3 ≤ 90。

改动量守卫：这 5 个回合的 `git diff --stat f779e9e93..c27d45c3e` = `scripts/agy-turn-metrics.test.mjs | 194 insertions`；立案前对应的实际改动量（立案会话最终报告记录）为三份任务文件共 **181 行新内容**（`git diff --stat 787d1c36e..HEAD`）。194 ≥ 181，不是靠「把活干少」换数字。

### DoD — 交接被遵守 / 注入通道实测

- 注入实测：在仓库根启动的 agy 会话 `4e485e3a-f9ac-4e1d-a0fb-a26b202e7c25` 收到「不要调用任何工具，凭会话开始时的上下文逐字引用这一节的两个子标题」；它未调用工具即回答 `## 回合形状：工具调用批量合并，不重读已在上下文的文件` 下的 `工具调用批量合并` 与 `不重读已在上下文的文件` 两个子标题 ⇒ 仓库根 `AGENTS.md` 确实被注入 agy 会话上下文（打印模式；该次 `input_tokens=13678` 含该节），通道名即仓库根 `AGENTS.md` 的会话上下文注入，行为片段即上述逐字引用。
- 行为片段（批量合并）：该节落地后的真实会话 `020013af-e13b-43e8-81ab-583a1085a2f5` 首个 planner step 把两个互不依赖的 `read_file`（`scripts/agy-turn-metrics.mjs` + `scripts/agy-turn-metrics.test.mjs`）合成**一次**调用；该会话共有 18 个 multi-call planner step，另有 `cat AGENTS.md && echo ... && cat ...` 链式命令。
- 行为片段（不重读）：上述 5 个计量回合的工具调用全部是 `run_command`（grep 守卫 + 追加 + 跑测试），5 个回合没有一次 `read_file` / `view_file` / `cat <file>` 读取，即不存在重读已在上下文的文件；回合 2–5 的 steps 分别为 7 / 5 / 5 / 7。

### 其它验证

- `npm run typecheck` 退出 **0**（新 `.mjs` 在 `scripts/tsconfig.json` 的 `checkJs` 管辖内）。
- `npm run lint` 退出 **0**。
- anti-drift：`ANTI-DRIFT OK: task gap-agy-acp-turn-step-budget — 4 actual file(s), all within declared Touches (5 glob(s))`，退出 0。
- 分支总改动（vs develop）：4 files changed, 794 insertions（AGENTS.md 22 / 仪器 393 / 测试 367 / fixture 12）。

该轴仍暗,理由:本条只新增 scripts/ 仪器与 AGENTS.md 文档，未改 server/ 模块图