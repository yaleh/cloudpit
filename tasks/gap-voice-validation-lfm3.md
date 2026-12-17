---
id: gap-voice-validation-lfm3
title: Voice 小模型验证：LFM3-Omni/Audio-2B 本地 harness 与真实语音输出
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
用冻结 manifest 中的同一批真实音频验证 LFM3-Omni-2B / LFM3-Audio-2B，作为“形态最接近当前 relay”的候选。模型权重放仓库外（`VOICE_VALIDATION_MODELS_DIR`），harness 只读 manifest、不修改 `server/`、`src/`、`shared/`、`package.json`。运行方式优先 llama.cpp GGUF（Q4_K_M/Q8_0 + mmproj；本机无 GPU，CPU 可跑），若 llama.cpp 的 OpenAI-compatible chat 不接受 `input_audio`，记录 not-evaluated 并停止，不伪造请求。两臂：no-context 与 system hotwords/context；prompt 基线用当前 relay 的整理语义，强制 text 输出并去掉 `<think></think>`/speech token。

## Plan
1. 读取 `manifest/voice-corpus.json` 与 `models.json`，校验模型文件存在且 sha256/bytes 匹配；不自动下载权重。
2. 启动本地 `llama-server`（或等价 SGLang 端点），绑定 localhost；记录 llama.cpp build/量化/model revision。
3. 对每条音频跑 no-context 与 system hotwords/context 两臂；greedy/温度 0；记录 `sampleId, arm, text, latencyMs, peakRss, modelRevision, quant, promptVersion, error`。
4. 规范化输出（去 think/speech token、空白与标点归一）并写 `out/lfm3.jsonl`；失败样本写 `not-evaluated` 原因，不丢样本。
5. 写单元测试：prompt 构造、上下文放置、输出规范化、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。

## AC
- [ ] `node experiments/voice-model-validation/lfm3/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/lfm3.jsonl` exit 0，输出条数 = manifest 样本数 × 2 臂（失败样本也以 not-evaluated 记录）。
- [ ] `node --test experiments/voice-model-validation/lfm3/run.test.mjs` exit 0，覆盖 prompt/上下文放置/规范化/缺失模型与 hash 不匹配的 fail-closed。
- [ ] 每条输出含 modelRevision、quant、promptVersion、arm、latencyMs、peakRss；模型不在 git；不发起任何外网请求。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空。
- [ ] 若 llama.cpp 无法接受 `input_audio`，运行记录明确写 `not-evaluated: llama.cpp chat audio field unsupported`，不得把空输出当成功。

## DoD
同一批真实音频在两臂都实际跑完（或明确 not-evaluated）；`out/lfm3.jsonl`、运行日志、模型 hash、llama.cpp build 与复跑命令可复现；模型与音频在仓库外；生产路径零改动。只写 harness 或只跑一条不算完成。

## Touches
- tasks/gap-voice-validation-lfm3.md
- experiments/voice-model-validation/lfm3/run.mjs (new)
- experiments/voice-model-validation/lfm3/prompt.mjs (new)
- experiments/voice-model-validation/lfm3/normalize.mjs (new)
- experiments/voice-model-validation/lfm3/run.test.mjs (new)