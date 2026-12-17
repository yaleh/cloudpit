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
- [ ] `node experiments/voice-model-validation/moss/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/moss.jsonl` exit 0，输出条数 = manifest 样本数 × 2 臂（不可运行臂以 not-evaluated 记录）。
- [ ] `node --test experiments/voice-model-validation/moss/run.test.mjs` exit 0，覆盖 hotword prompt、时间戳/说话人剥离、空输出、缺失模型/hash 不匹配。
- [ ] 每条输出同时保留 `rawText` 与 `normalizedText`；normalizedText 不含 `[S0N]`/时间戳；hotwords 臂的 prompt 实际包含热词（测试断言）。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求（除非用户另行授权）。
- [ ] 无 GPU 且 CPU 运行时，报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数。

## DoD
MOSS 0.9B 在同一批真实音频上实际跑完 no-hotwords 与 hotwords 两臂（或明确 not-evaluated）；`out/moss.jsonl`、运行日志、模型 hash、运行时/硬件与复跑命令可复现；规范化后的文本可直接交给打分任务；生产路径零改动。只跑一条或只保留 rawText 不算完成。

## Touches
- tasks/gap-voice-validation-moss.md
- experiments/voice-model-validation/moss/run.mjs (new)
- experiments/voice-model-validation/moss/prompt.mjs (new)
- experiments/voice-model-validation/moss/normalize.mjs (new)
- experiments/voice-model-validation/moss/run.test.mjs (new)