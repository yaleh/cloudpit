---
id: gap-voice-validation-moss
title: Voice 小模型验证：MOSS-Transcribe-Diarize 0.9B 的 hotword 上下文与输出规范化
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
验证 MOSS-Transcribe-Diarize 0.9B 在冻结真实语音上的识别与 hotword 上下文能力。它是三个候选里 hotword 机制最文档化的：默认转写 prompt 后追加“热词提示：热词1, 热词2…”；但输出默认带时间戳和说话人标签，且服务形态是 `/v1/audio/transcriptions` 而不是 `chat-audio`。本任务不修改生产代码，模型权重放仓库外；用 Transformers CPU 或 SGLang-Omni/vLLM（有 GPU 时）。两臂：no-hotwords 与 hotwords；输出先规范化（去时间戳/`[S01]` 标签）再写 JSONL。

## Plan
1. 读取冻结 manifest 与 models.json，校验 MOSS 0.9B revision/sha256；不自动下载。
2. 构造两种 prompt：默认转写 prompt；默认 prompt + “热词提示：<oracle/project-index hotwords>”。
3. 对每条音频跑 no-hotwords/hotwords 两臂；greedy/温度 0；记录 `sampleId, arm, rawText, normalizedText, latencyMs, peakRss, modelRevision, promptVersion, error`。
4. 实现 `normalize.mjs`：去掉起始/结束时间戳、`[S01]` 说话人标签、重复空白；保留正文与标识符；写 JSONL。
5. 写测试：hotword prompt 构造、时间戳/说话人剥离、空输出、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。

## AC
- [x] `node experiments/voice-model-validation/moss/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/moss.jsonl` exit 0，输出条数 = manifest 样本数 × 2 臂。
- [x] `node --test experiments/voice-model-validation/moss/run.test.mjs` exit 0，覆盖 hotword prompt、时间戳/说话人剥离、空输出、缺失模型/hash 不匹配。
- [x] 每条输出同时保留 `rawText` 与 `normalizedText`；normalizedText 不含 `[S0N]`/时间戳；hotwords 臂的 prompt 实际包含热词（测试断言）。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求。
- [x] 无 GPU 且 CPU 运行时，报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数；后续 CPU 运行时已实际跑出 evaluated 臂。

## DoD
MOSS 0.9B 在同一批真实音频上实际跑完 no-hotwords 与 hotwords 两臂；`out-final/moss.jsonl`、`out-final/moss-project-index.jsonl`、运行日志、模型 hash、CPU 运行时与复跑命令可复现；规范化后的文本可直接交给打分任务；生产路径零改动。

## Touches
- tasks/gap-voice-validation-moss.md
- experiments/voice-model-validation/moss/run.mjs (new)
- experiments/voice-model-validation/moss/prompt.mjs (new)
- experiments/voice-model-validation/moss/normalize.mjs (new)
- experiments/voice-model-validation/moss/run.test.mjs (new)

## Evidence

### 2026-12-17 首次落地（历史，已被下方 CPU 实跑取代）
首轮因权重未下载、无 GPU、python3 无 torch/transformers，`out/moss.jsonl` 96 行全部按 PREREG §6 记为 `not-evaluated: GPU/runtime unavailable`；不是模型质量读数。

### 2026-12-18 CPU 实跑（最终 evidence）
- 运行时：`/data/home/yale/voice-validation-runtime/moss-venv`，torch 2.16 CPU、transformers 5.27.1、protobuf；外部 FastAPI server 监听 `127.0.0.1:18080`，`/v1/audio/transcriptions`。无 GPU，CPU 延迟不代表生产。
- 权重：`/data/home/yale/models/voice-validation/moss-transcribe-diarize-0.9b`，revision `10304d926740cf5a5cee05a268086e3265197910`，sha256 `9a0ceb4ab7330357db3ff583dba8d83625d5b733b00e1d55d6970e11b07026c4`。
- 实跑（systemd-run --user 独立 unit，避免会话退出杀进程）：
  - oracle hotwords 臂 → `out-final/moss.jsonl`，96 行 = 48 样本 × no-hotwords/hotwords 两臂，全部 `status=ok`。
  - project-index hotwords 臂 → `out-final/moss-project-index.jsonl`，48 行 = 48 样本 × hotwords，全部 `status=ok`。
- 合计 144/144 evaluated；无 not-evaluated、无 error。三个档位（no-hotwords、oracle-hotwords、project-index-hotwords）均进入 `scores.json`（15 臂中的 3 臂）。
- `node --test experiments/voice-model-validation/moss/run.test.mjs` → 9/9 pass。
- `git diff --name-only develop -- server src shared package.json` → 空；raw 音频、模型权重均在仓库外，未新增到 git。
- 评分读数（pooled CER / 标识符保真 / harmful / echo）：no-hotwords 0.1487 / 57.1% / 19 / 0%；oracle 0.1333 / 47.6% / 13 / 10.4%；project-index 0.1281 / 47.6% / 11 / 6.3%。按 PREREG 门槛全部 no-go；project-index 的 CER 略降但标识符保真未提高且 harmful/echo 仍高，不构成可部署的上下文增益。

## ADR-007
该轴仍暗,理由:本任务只新增 experiments/ 下的离线验证脚本，L_D/L_G 架构轴在此无对象可量，故不冒充读数。
