---
id: gap-voice-validation-scoring
title: Voice 小模型验证：统一打分、配对比较与报告
status: needs-human
labels:
  - gap
  - voice
  - observation
parent: null
children: []
extra:
  schema: plan
depends_on:
  - gap-voice-validation-lfm3
  - gap-voice-validation-qwen3-asr
  - gap-voice-validation-moss
goal_ac: AC-531
---
## Proposal
把三个模型输出的 JSONL 放到同一套打分与报告里，回答“识别能力 + 上下文是否真的有用”，不修改生产代码。复用项目已出货的只读量具（`identifierFidelity`、semantic judge、voice-phase0 口径）而不是另造一套；spec 里明确 CPU 延迟不代表生产，not-evaluated 臂不参与 go/no-go。报告必须逐样本在前、聚合在后，并给 N/置信区间，避免用单个百分比外推。

## Plan
1. 定义统一样本键与规范化：全半角、标点、空白、数字写法；中文 CER 按字符，英文 WER 按词；标识符单独切分。
2. `score.mjs` 读取 lfm3/qwen3/moss JSONL + 冻结参考，计算 CER/WER、标识符逐字保真、有害错误率、语义 ✅/◐/❌、上下文回声/误插、p50/p90、峰值内存；缺失臂标 `not-evaluated`。
3. `report.mjs` 生成逐样本表 + 每模型/臂聚合 + 与当前 relay 已记录输出的配对比较；CPU 延迟单列“非生产代表”。
4. 用合成 fixture 写测试：中文 CER、英文 WER、标识符保真、上下文回声、空输出、缺失臂、阈值不放宽；测试不读真实音频。
5. 报告显式列出数据/模型边界：最近 voice-data 未保存 context，oracle/project-index 是重建；relay 基线来自已记录输出而非重放。

## AC
- [x] `node --test experiments/voice-model-validation/tests/score.test.mjs` exit 0，覆盖 CER/WER、标识符保真、上下文回声、空输出、缺失臂。
- [x] `node experiments/voice-model-validation/score.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --inputs /data/home/yale/voice-validation-data/out --references /data/home/yale/voice-validation-data/references.json --out /data/home/yale/voice-validation-data/out/scores.json` exit 0，每个模型/臂都有逐样本读数或 not-evaluated。
- [x] `node experiments/voice-model-validation/report.mjs --scores /data/home/yale/voice-validation-data/out/scores.json --prereg experiments/voice-model-validation/PREREG.md --out experiments/voice-model-validation/REPORT.md` exit 0，报告含逐样本表、聚合、N、p50/p90 与“CPU 延迟非生产代表”声明。
- [x] 报告显式写明 context 重建/oracle 的性质；不把 relay 记录输出当逐字金标。
- [x] `git diff --name-only develop -- server src shared package.json` 为空。

## DoD
`REPORT.md` 与 `scores.json` 由真实三模型输出生成；逐样本可追溯，聚合可复算；缺失/不可运行臂标 not-evaluated 而不是 0 分；生产路径零改动。只写打分脚本不跑真实输出不算完成。

## Touches
- tasks/gap-voice-validation-scoring.md
- experiments/voice-model-validation/score.mjs (new)
- experiments/voice-model-validation/report.mjs (new)
- experiments/voice-model-validation/normalize.mjs (new)
- experiments/voice-model-validation/tests/score.test.mjs (new)
- experiments/voice-model-validation/REPORT.md (new)

## Evidence

执行环境：worktree `/data/home/yale/work/claudecodeui-worktrees/gap-voice-validation-scoring`，branch `task/gap-voice-validation-scoring`；`git merge --no-edit develop` → Already up to date（develop `d96ec3bd6`）；实现提交 `b57a52755`，报告重生成 `1004c2a2f`。

- **AC-1**：`node --test experiments/voice-model-validation/tests/score.test.mjs` exit 0，**14/14 通过**（合成 fixture，不读真实音频）：中文 CER 按字符、英文 WER 按词、全半角/标点/中文数字归一（`十五秒` 与 `15秒` 归一前不等、归一后 CER=0）、标识符逐字保真（`voice.service.ts`/`useVoiceInput` 丢点丢大小写即 0）、上下文回声区分“正确命中”与“引入热词”、空输出是有效读数而非 not-evaluated、退化重复计入有害插入、缺失臂 not-evaluated、阈值常量固定为 0.02/0.05/2% 且 R1 不放宽、报告逐样本在前且含边界声明。
- **AC-2**：score 命令 exit 0。`scores.json` 共 **15 臂 = 5 个模型行 × PREREG 3 档**，每臂 **48 条逐样本记录**（15×48，无缺行）：**4 个 evaluated**（lfm3-omni / no-context 与 oracle-hotwords、lfm3-audio / 同两臂；来自真实 `lfm3.jsonl`、`lfm3-audio.jsonl`），**6 个 not-evaluated**（qwen3-asr 1.7B 与 0.6B 的 no-context/oracle-hotwords、moss 的 no-hotwords/hotwords；原因为 `not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr'/'torch')` 与权重缺失），**5 个 missing**（五个模型行都没有 project-index-hotwords 记录，逐样本标 not-evaluated，不是 0 分）。真实读数（pooled）：lfm3-omni no-context CER 0.2707 / WER 0.2443 / 标识符 42.9% (9/21) / harmful 8；oracle-hotwords CER 0.5274 / WER 0.3154 / 47.6% (10/21) / harmful 18；lfm3-audio no-context CER 0.8606 / WER 0.5604 / 57.1% (12/21) / harmful 5；oracle-hotwords CER 0.7401 / WER 0.4360 / 42.9% (9/21) / harmful 29。逐臂 R1–R3 对 relay 基线为 fail、R5 语义 not-evaluated、R6 pass；这些是读数，不是本任务的 go/no-go 结论。
- **AC-3**：report 命令 exit 0；`REPORT.md` **991 行**，`## 2. 逐样本读数` 在 `## 3. 聚合` 之前（机械断言顺序），含 N=48、每臂 p50/p90、Wilson 95% CI、`CPU 延迟非生产代表` 与 `CPU 延迟不代表生产`、relay 配对比较、hotwords-vs-no-context 配对（pooled 与 mean 两个 ΔCER）、PREREG §4 六条门槛逐臂读数。
- **AC-4**：`REPORT.md` §1 显式写明：`verbatim` 是 relay 的 baseline-asr-of-record，**不是独立人工逐字金标**；`intent` 只是语义意图；`oracle-hotwords` 是从参考提取的诊断上界、不可部署；`project-index-hotwords` 是冻结时重建、**不是当时上下文**；最近 `voice-data` 未保存当时 context，**不声称重放了当时上下文**；relay 基线**来自已记录输出**（`references.json`），不是重放。
- **AC-5**：`git diff --name-only develop -- server src shared package.json` → 0 行。
- **DoD**：`scores.json`（`/data/home/yale/voice-validation-data/out/scores.json`）与 `REPORT.md` 均由真实 JSONL（lfm3/lfm3-audio/qwen3-asr/moss）生成，逐样本可追溯到 sampleId，聚合可由逐样本复算；not-evaluated/missing 均以原因落盘而非 0 分；生产路径零改动。复用出货量具而不复制：`src/shared/identifierFidelity.ts#identifierFidelity`（逐字、大小写敏感）与 `scripts/voice-phase0-report.mjs#editDistance`；`normalize.mjs` 只提供 PREREG §3 的归一形。语义轴按 PREREG §3 需要固定 judge 模型（记录 revision），本环境无固定 judge，因此记为 not-evaluated 并披露，不伪造 ✅/◐/❌。
- **Anti-drift**：`anti-drift-touches-check.js --task gap-voice-validation-scoring --worktree <worktree> --merge-target develop` → `ANTI-DRIFT OK — 5 actual file(s), all within declared Touches (6 glob(s))`（exit 0）。
- **Bare-filename scan**：worktree exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan`；同一读数在 develop 主检出复现（exit 1），该 canary 只存在于 quay 交付树，本仓库没有该 carrier，非本任务引入；未伪造 carrier。
- **worker-driver --verify-run**：`classification=not-evaluated, reason=no-scoped-command-declared, mustFix=[]`；`--verify-rerun` → `state=not-evaluated, reason=verify-state-missing`。本任务未声明 scoped gate。

## ADR-007
该轴仍暗,理由:本任务只新增 experiments/voice-model-validation 下的离线打分/报告与合成单测，未改 server/src/shared 依赖边，架构暗轴不由本任务观测。

## Blocker

**2026-12-17T08:51:18.769Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: suite NOT run (refused) — [full-suite-runner] SUITE-NOT-RUN branch=single-flight-refusal ts=2026-12-17T08:51:09.686Z reason="another runner is already in flight (state=running, pid=3700617); re-run after it finishes" — no test was executed by this round
- run_id：wk-prod-anchor
- session_id：0ad20f43-9eae-41d5-b181-88d7abf1cdb4

## Needs-Human

**执行 2026-12-17T08:51:20.085Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed：本轮失败已被独立证据确认为**基建事件**（subtype=refused），同一代内的基建重试预算已用尽（第二次已确认基建失败）⇒ 停止重派，⛔ 不再拿新会话撞同一堵墙。⛔ 未计入实现重试预算；人的 resolve（needs-human→ready）会开启新一代并恢复整份额度：infra budget: generation=genesis (this task has no needs-human→ready resolve event on the carrier); included=2 attempt(s); verdicts: infra-refused-exempt=2; confirmed-infra=2/1 [refused=2]; excluded-pre-reset=0; duplicate-records=0; remaining=0 — a second confirmed infrastructure failure inside the same generation parks this task instead of spending another worker session; the ordinary implementation retry budget was NOT consumed (confirmed infra failures never do), and a human resolve (needs-human→ready, kind=resolve) starts a new generation with a full budget
- 失败步/判词：step=suite: suite NOT run (refused) — [full-suite-runner] SUITE-NOT-RUN branch=single-flight-refusal ts=2026-12-17T08:51:09.686Z reason="another runner is already in flight (state=running, pid=3700617); re-run after it finishes" — no test was executed by this round
- run_id：wk-prod-anchor
- session_id：0ad20f43-9eae-41d5-b181-88d7abf1cdb4
- suite 日志：/home/yale/work/claudecodeui/.quay/fan-in-suite-gap-voice-validation-scoring~wk-prod-anchor~1797497467316-cc274c.log
- fan-in 日志：/home/yale/work/claudecodeui/.quay/fan-in-gap-voice-validation-scoring-wk-prod-anchor.log
