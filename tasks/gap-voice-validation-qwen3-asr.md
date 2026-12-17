---
id: gap-voice-validation-qwen3-asr
title: Voice 小模型验证：Qwen3-ASR 1.7B/0.6B 的 system 上下文与识别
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
验证 Qwen3-ASR 1.7B 与 0.6B 在冻结真实语音上的识别与“ASR 时上下文”能力。它是三个候选里上下文机制最明确的：chat template 把 system 文本放进独立 system turn，user turn 只放 audio token；GSR-Bench 报告 hotwords/长上下文/对话历史能降低 CER。本任务不修改生产代码，模型权重放仓库外。运行方式：有 GPU 用 vLLM `/v1/chat/completions`（`audio_url`），无 GPU 用 Transformers CPU；CPU 延迟只作质量验证，不代表生产。两模型各两臂：no-context 与 system hotwords；1.7B 若资源允许再报 long-context 臂，但不作为本任务完成条件。

## Plan
1. 读取冻结 manifest 与 models.json，校验 Qwen3-ASR 1.7B/0.6B 的 revision/sha256；不自动下载。
2. 构造两种 system：空/仅转写指令，与“热词：<oracle/project-index hotwords>”；音频走 `audio_url`（data URI 或本地临时 URL，按运行时实际支持选择）。
3. 1.7B 与 0.6B 各跑 no-context/hotwords 两臂，greedy；用 `parse_asr_output` 去掉语言前缀；记录 `sampleId, model, arm, text, latencyMs, peakRss, promptTokens, audioTokens, contextEcho, error`。
4. 统计上下文回声/误插：输出是否原样复述 system 热词；空输出/静音样本写 `NO_SPEECH` 而非成功。
5. 写测试：system 放置、解析、空输出、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。无 GPU 且 CPU 不可行时，把对应模型/臂标 `not-evaluated` 并保留任务未完成。

## AC
- [ ] `node experiments/voice-model-validation/qwen3-asr/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/qwen3-asr.jsonl` exit 0，输出条数 = manifest 样本数 × 2 模型 × 2 臂（不可运行臂以 not-evaluated 记录）。
- [ ] `node --test experiments/voice-model-validation/qwen3-asr/run.test.mjs` exit 0，覆盖 system 上下文放置、`parse_asr_output`、空输出、缺失模型/hash 不匹配。
- [ ] 每条输出含模型 revision/hash、arm、latencyMs、peakRss、promptTokens、audioTokens、contextEcho；hotwords 臂的 system 文本实际进入请求（测试断言）。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求（除非用户另行授权）。
- [ ] 无 GPU 且 CPU 运行时，输出与报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数。

## DoD
1.7B 与 0.6B 在同一批真实音频上实际跑完 no-context 与 hotwords 两臂（或明确 not-evaluated）；`out/qwen3-asr.jsonl`、运行日志、模型 hash、运行时/硬件与复跑命令可复现；生产路径零改动。只跑 0.6B 或只跑 no-context 不算完成。

## Touches
- tasks/gap-voice-validation-qwen3-asr.md
- experiments/voice-model-validation/qwen3-asr/run.mjs (new)
- experiments/voice-model-validation/qwen3-asr/prompt.mjs (new)
- experiments/voice-model-validation/qwen3-asr/parse.mjs (new)
- experiments/voice-model-validation/qwen3-asr/run.test.mjs (new)