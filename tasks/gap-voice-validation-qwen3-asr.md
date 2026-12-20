---
id: gap-voice-validation-qwen3-asr
title: Voice 小模型验证：Qwen3-ASR 1.7B/0.6B 的 system 上下文与识别
status: done
labels:
  - gap
  - voice
  - observation
parent: null
children: []
extra:
  schema: plan
depends_on:
  - gap-voice-validation-corpus-prereg
goal_ac: AC-531
---
## Proposal
验证 Qwen3-ASR 1.7B 与 0.6B 在冻结真实语音上的识别与“ASR 时上下文”能力。它是三个候选里上下文机制最明确的：chat template 把 system 文本放进独立 system turn，user turn 只放 audio token；GSR-Bench 报告 hotwords/长上下文/对话历史能降低 CER。本任务不修改生产代码，模型权重放仓库外。运行方式：有 GPU 用 vLLM `/v1/chat/completions`（`audio_url`），无 GPU 用 Transformers CPU；CPU 延迟只作质量验证，不代表生产。两模型各两臂：no-context 与 system hotwords。

## Plan
1. 读取冻结 manifest 与 models.json，校验 Qwen3-ASR 1.7B/0.6B 的 revision/sha256；不自动下载。
2. 构造两种 system：空/仅转写指令，与“热词：<oracle/project-index hotwords>”；音频走本地 data URI。
3. 1.7B 与 0.6B 各跑 no-context/hotwords 两臂，greedy；用 `parse_asr_output` 去掉语言前缀；记录 `sampleId, model, arm, text, latencyMs, peakRss, promptTokens, audioTokens, contextEcho, error`。
4. 统计上下文回声/误插；空输出/静音样本写 `NO_SPEECH` 而非成功。
5. 写测试：system 放置、解析、空输出、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。

## AC
- [x] `node experiments/voice-model-validation/qwen3-asr/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/qwen3-asr.jsonl` exit 0，输出条数 = manifest 样本数 × 2 模型 × 2 臂。
- [x] `node --test experiments/voice-model-validation/qwen3-asr/run.test.mjs` exit 0，覆盖 system 上下文放置、`parse_asr_output`、空输出、缺失模型/hash 不匹配。
- [x] 每条输出含模型 revision/hash、arm、latencyMs、peakRss、promptTokens、audioTokens、contextEcho；hotwords 臂的 system 文本实际进入请求（测试断言）。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求。
- [x] 无 GPU 且 CPU 运行时，输出与报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数；后续 CPU 运行时已实际跑出 evaluated 臂。

## DoD
1.7B 与 0.6B 在同一批真实音频上实际跑完 no-context 与 hotwords 两臂；`out-final/qwen3-asr.jsonl`、`out-final/qwen3-asr-project-index.jsonl`、运行日志、模型 hash、CPU 运行时与复跑命令可复现；生产路径零改动。

## Touches
- tasks/gap-voice-validation-qwen3-asr.md
- experiments/voice-model-validation/qwen3-asr/run.mjs (new)
- experiments/voice-model-validation/qwen3-asr/prompt.mjs (new)
- experiments/voice-model-validation/qwen3-asr/parse.mjs (new)
- experiments/voice-model-validation/qwen3-asr/run.test.mjs (new)
- experiments/voice-model-validation/qwen3-asr/infer.py (new)

## Evidence

### 2026-12-17 首次落地（历史，已被下方 CPU 实跑取代）
worktree `/home/yale/work/claudecodeui-worktrees/gap-voice-validation-qwen3-asr`，branch `task/gap-voice-validation-qwen3-asr`；实现提交 `de5fd4b56`。首轮因本机无 GPU、无 Python 推理运行时、checkpoint 未下载，192 行全部为 `not-evaluated: GPU/runtime unavailable`；这不是模型质量读数。

### 2026-12-18 CPU 实跑（最终 evidence）
- 运行时：`/data/home/yale/voice-validation-runtime/venv`，torch 2.16 CPU、transformers 4.57.6、`qwen-asr`；无 GPU，CPU 延迟不代表生产。
- 权重：`/data/home/yale/models/voice-validation/qwen3-asr-1.7b`（revision `7278e1e70fe206f11671096ffdd38061171dd6e5`）与 `qwen3-asr-0.6b`；逐文件 sha256/bytes 由 harness 校验。
- 实跑命令（systemd-run --user 独立 unit，避免会话退出杀进程）：
  - `qwen3-asr/run.mjs` → `/data/home/yale/voice-validation-data/out-final/qwen3-asr.jsonl`，96 行 = 48 样本 × 2 模型 × no-context/oracle-hotwords 两臂，全部 `status=ok`。
  - `qwen3-asr/run.mjs`（project-index context）→ `out-final/qwen3-asr-project-index.jsonl`，96 行 = 48 × 2 模型 × project-index-hotwords，全部 `status=ok`。
- 合计 192/192 evaluated；无 `not-evaluated`、无 error。Qwen 1.7B/0.6B 的 no-context、oracle-hotwords、project-index-hotwords 三档均进入 `scores.json`（15 臂中的 6 臂）。
- 已修复 >2 GiB checkpoint 的哈希问题：`sha256File` 改为流式读取（commit `7cd4c2764`，cherry-pick 自 `author` 的 `e5318c2ad`），避免 `ERR_FS_FILE_TOO_LARGE`。
- `node --test experiments/voice-model-validation/qwen3-asr/run.test.mjs` → 10/10 pass。
- `git diff --name-only develop -- server src shared package.json` → 空；raw 音频、模型权重均在仓库外，未新增到 git。
- 评分读数（pooled CER / 标识符保真 / harmful）：1.7B no-context 0.1266 / 57.1% / 7；1.7B oracle 0.1219 / 66.7% / 7；1.7B project-index 0.1289 / 52.4% / 9；0.6B no-context 0.1595 / 52.4% / 5；0.6B oracle 0.1548 / 38.1% / 7；0.6B project-index 0.1548 / 38.1% / 7。按 PREREG 门槛全部 no-go；oracle 仅 1.7B 有 CER 小幅增益，project-index 无可部署增益。

## ADR-007
该轴仍暗,理由:本任务只新增 experiments/ 下的离线验证 harness 与合成单测，未改 server/src/shared 依赖边，架构暗轴不由本任务观测。
