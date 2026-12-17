---
id: gap-voice-validation-moss
title: Voice 小模型验证：MOSS-Transcribe-Diarize 0.9B 的 hotword 上下文与输出规范化
status: ready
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
2. 构造两种 prompt：默认转写 prompt；默认 prompt + “热词提示：<oracle/project-index hotwords>”。不启用不必要的 diarization 输出，或规范化时剥离。
3. 对每条音频跑 no-hotwords/hotwords 两臂；greedy/温度 0；记录 `sampleId, arm, rawText, normalizedText, latencyMs, peakRss, modelRevision, promptVersion, error`。
4. 实现 `normalize.mjs`：去掉起始/结束时间戳、`[S01]` 说话人标签、重复空白；保留正文与标识符；写 `out/moss.jsonl`。
5. 写测试：hotword prompt 构造、时间戳/说话人剥离、空输出、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。

## AC
- [x] `node experiments/voice-model-validation/moss/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/moss.jsonl` exit 0，输出条数 = manifest 样本数 × 2 臂（不可运行臂以 not-evaluated 记录）。
- [x] `node --test experiments/voice-model-validation/moss/run.test.mjs` exit 0，覆盖 hotword prompt、时间戳/说话人剥离、空输出、缺失模型/hash 不匹配。
- [x] 每条输出同时保留 `rawText` 与 `normalizedText`；normalizedText 不含 `[S0N]`/时间戳；hotwords 臂的 prompt 实际包含热词（测试断言）。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求（除非用户另行授权）。
- [x] 无 GPU 且 CPU 运行时，报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数。

## DoD
MOSS 0.9B 在同一批真实音频上实际跑完 no-hotwords 与 hotwords 两臂（或明确 not-evaluated）；`out/moss.jsonl`、运行日志、模型 hash、运行时/硬件与复跑命令可复现；规范化后的文本可直接交给打分任务；生产路径零改动。只跑一条或只保留 rawText 不算完成。

## Touches
- tasks/gap-voice-validation-moss.md
- experiments/voice-model-validation/moss/run.mjs (new)
- experiments/voice-model-validation/moss/prompt.mjs (new)
- experiments/voice-model-validation/moss/normalize.mjs (new)
- experiments/voice-model-validation/moss/run.test.mjs (new)

## Evidence
- AC1: `node experiments/voice-model-validation/moss/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/moss.jsonl` exit 0；`/data/home/yale/voice-validation-data/out/moss.jsonl` 共 96 行 = 48 样本 × 2 臂；两臂本次均按 PREREG §6 记录为 `not-evaluated`（权重未下载、无 GPU、python3 无 torch/transformers），未伪造任何转写。
- AC2: `node --test experiments/voice-model-validation/moss/run.test.mjs` → tests 9 / pass 9 / fail 0，exit 0；覆盖 hotword prompt 构造、时间戳与 `[S0N]` 剥离、空输出、缺失模型（not-evaluated 行）、present-but-corrupt 权重 fail-closed、假本地 `/v1/audio/transcriptions` 端到端。
- AC3: 96/96 行同时含 `rawText` 与 `normalizedText`；normalizedText 全部不含 `[S0N]`/时间戳（`hasDiarizationArtifacts` 逐行断言）；48/48 hotwords 行 `promptText` 含 `热词提示：` 与 oracle 26 热词，48/48 no-hotwords 行不含热词；测试在 multipart 线上断言 prompt 实际包含热词，并断言 rawText 保留时间戳/说话人标签、normalizedText 已剥离。
- AC4: `git diff --name-only develop -- server src shared package.json` 输出为空；实现只在 `experiments/voice-model-validation/moss/`；`assertLocalUrl` 只接受 loopback，空跑不发起任何请求（测试中的假服务端仅绑定 127.0.0.1）。
- AC5: `/data/home/yale/voice-validation-data/out/moss.jsonl.run.json` 与 `moss.jsonl.report.md` 明确写 `not-evaluated: GPU/runtime unavailable (model weights missing at …; no GPU detected; transformers/torch unavailable (ModuleNotFoundError: No module named 'torch'))`；status=not-evaluated，evaluatedArms=[]，notEvaluatedArms=[no-hotwords,hotwords]，counts.ok=0/counts.noSpeech=0/counts.notEvaluated=96，not-evaluated 96 条不计入完成数。
- 运行读数: model revision `10304d926740cf5a5cee05a268086e3265197910`；权重 sha256 `9a0ceb4ab7330357db3ff583dba8d83625d5b733b00e1d55d6970e11b07026c4`（manifest 值，文件缺失）；hardware: 128 cpus / 265182744576 bytes / linux x64 / gpu.available=false；runtime.available=false；promptVersion=`moss-transcribe-diarize-asr-zh-v1`。
- 复跑: `moss.jsonl.run.json` 的 `reproCommand` 固定为仓库根相对路径（不 pin worktree 绝对路径），运行日志 `out/moss.jsonl.run.log`；权重/音频/输出全部在仓库外，`git ls-files` 未新增音频或权重。
- 交付边界: 因权重缺失且用户未授权下载/外网请求，本次没有真实模型输出；本任务按 DoD 的显式分支“或明确 not-evaluated”完成，不声称任何 go/no-go 读数，下游打分任务应把这些臂视为缺失而非 0 分。
该轴仍暗,理由:本任务只新增 experiments/ 下的离线验证脚本，L_D/L_G 架构轴在此无对象可量，故不冒充读数