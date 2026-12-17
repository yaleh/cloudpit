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
用冻结 manifest 中的同一批真实音频验证 LFM3-Omni-2B / LFM3-Audio-2B，作为“形态最接近当前 relay”的候选。模型权重放仓库外（`VOICE_VALIDATION_MODELS_DIR`），harness 只读 manifest、不修改 `server/`、`src/`、`shared/`、`package.json`。运行方式优先 llama.cpp GGUF（Q4_K_M/Q8_0 + mmproj；本机无 GPU，CPU 可跑），若 llama.cpp 的 OpenAI-compatible chat 不接受 `input_audio`，记录 not-evaluated 并停止，不伪造请求。两臂：no-context 与 system hotwords/context；prompt 基线用当前 relay 的整理语义，强制 text 输出并去掉 ` thinking</think>`/speech token。

## Plan
1. 读取 `manifest/voice-corpus.json` 与 `models.json`，校验模型文件存在且 sha256/bytes 匹配；不自动下载权重。
2. 启动本地 `llama-server`（或等价 SGLang 端点），绑定 localhost；记录 llama.cpp build/量化/model revision。
3. 对每条音频跑 no-context 与 system hotwords/context 两臂；greedy/温度 0；记录 `sampleId, arm, text, latencyMs, peakRss, modelRevision, quant, promptVersion, error`。
4. 规范化输出（去 think/speech token、空白与标点归一）并写 `out/lfm3.jsonl`；失败样本写 `not-evaluated` 原因，不丢样本。
5. 写单元测试：prompt 构造、上下文放置、输出规范化、缺失模型/hash 不匹配 fail-closed；不提交音频或权重。

## AC
- [x] `node experiments/voice-model-validation/lfm3/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/lfm3.jsonl` exit 0，输出条数 = manifest 样本数 × 2 臂（失败样本也以 not-evaluated 记录）。
- [x] `node --test experiments/voice-model-validation/lfm3/run.test.mjs` exit 0，覆盖 prompt/上下文放置/规范化/缺失模型与 hash 不匹配的 fail-closed。
- [x] 每条输出含 modelRevision、quant、promptVersion、arm、latencyMs、peakRss；模型不在 git；不发起任何外网请求。
- [x] `git diff --name-only develop -- server src shared package.json` 为空。
- [x] 若 llama.cpp 无法接受 `input_audio`，运行记录明确写 `not-evaluated: llama.cpp chat audio field unsupported`，不得把空输出当成功。

## DoD
同一批真实音频在两臂都实际跑完（或明确 not-evaluated）；`out/lfm3.jsonl`、运行日志、模型 hash、llama.cpp build 与复跑命令可复现；模型与音频在仓库外；生产路径零改动。只写 harness 或只跑一条不算完成。

## Touches
- tasks/gap-voice-validation-lfm3.md
- experiments/voice-model-validation/lfm3/run.mjs (new)
- experiments/voice-model-validation/lfm3/prompt.mjs (new)
- experiments/voice-model-validation/lfm3/normalize.mjs (new)
- experiments/voice-model-validation/lfm3/run.test.mjs (new)

## Evidence

运行日期 2026-12-17。本机 128 核 / 246 GiB，无 GPU；CPU 延迟不代表生产。

- 模型（仓库外 `/data/home/yale/models/voice-validation/`，按 `manifest/models.json` 逐文件校验 sha256/bytes）：
  - `lfm3-omni-2b-gguf` @ `d508b88f08a5b4286f2d2805a6a8d69a0ff44c72`，Q4_K_M；主权重 `9f8d30e9d4fd7a9349d586e077988229b3ca0a0e4ad730897563d1eccc9893e2`（1099630080 B），mmproj `0a746c0794782a16d4456b230c2a0b5888a2d94a6677211edbed7d7a4177a39a`（291586720 B）。
  - `lfm3-audio-2b-gguf` @ `16545e15b5d3a32fb419bc7a35a5874eff7ff830`，Q4_K_M；主权重 `9a773289bd321ed879cd3a76545f6aca506e403851a45fb315420aee45625be2`（1099626016 B），mmproj `1a3a895160aad17c1f52117a6ee4cea8e68988651ea5a33c5b990539e8eae81d`（172418048 B）。
  - 权重由操作者一次性从上述固定 revision 取回；harness 不下载、仓库不提交（`git ls-files '*.gguf'` = 0）。
- 运行时：llama.cpp `0.8.0-dev (build 11960, commit 8642541b2)`，`llama-server --version` 读回；CPU 16 线程；`--host 127.0.0.1`；`/props` 报告 `modalities.audio=true`。
- AC1：AC 原文命令 exit 0；`out/lfm3.jsonl` 96 行 = 48 样本 × 2 臂（no-context / oracle-hotwords 各 48），`status=ok` 96，`not-evaluated` 0。latency p50=1372 ms、p90=2474 ms（min 476 / max 3524），峰值 RSS 3285 MB。输出 sha256 `9cdbe53a70db9637680ae2b4df5f8082c99db5c315886a2204a96269022282ab`。
- AC2：`node --test experiments/voice-model-validation/lfm3/run.test.mjs` exit 0，10/10 pass（prompt 逐字与上下文放置、规范化、缺失模型/hash 不匹配 fail-closed、本地 URL 守卫、`input_audio` 拒绝识别）。
- AC3：96/96 行均含 `modelRevision, quant, promptVersion, arm, latencyMs, peakRss`，缺失字段 0；模型不在 git；harness 仅访问 `127.0.0.1`（`assertLocalUrl` 拒绝非本地 URL），不调用 `/tts`，不向云端发送音频。
- AC4：merge develop 后 `git diff --name-only develop -- server src shared package.json` 为空；本任务 diff 仅 `experiments/voice-model-validation/lfm3/` 的 4 个新文件。
- AC5：llama.cpp b11960 的 OpenAI-compatible `/v1/chat/completions` 接受 `input_audio`（server-common.cpp 的 `input_audio` 分支），本批 96/96 请求成功，未出现 `not-evaluated: llama.cpp chat audio field unsupported`；该条件未触发。空输出会记 `status=no-speech`/`NO_SPEECH`，本次 0 条，未把空输出当成功。
- 附加读数（同 harness 的第二个 LFM3 权重，单独文件，不计入 AC1 的 96 条）：`--model lfm3-audio-2b-gguf --out .../lfm3-audio.jsonl` exit 0，96/96 ok，latency p50=1667 ms、p90=20779 ms（max 22071），峰值 RSS 3747 MB；输出 sha256 `af9d4895af7ab7e4789d24ca0e8481e9cece2583842490b1851fe66576b2ef01`。
- 复跑命令、产物路径、构建信息与模型 hash 见 `/data/home/yale/voice-validation-data/out/lfm3.jsonl.run.json`、`lfm3-audio.jsonl.run.json` 及同名 `.server.log`；两条 `reproCommand` 均为仓库相对脚本路径。
- Prompt：relay `relay-2026-10-22` 逐字 + 模型卡指定的 `Perform ASR in Chinese.`（实测不加该行时模型会把中文录音翻成英文，sample 1030736d）；`promptVersion = relay-2026-10-22+lfm3-asr-zh-v1`。
- 边界：本任务只产出 harness 与逐样本 JSONL，不做 CER/WER/语义打分与 go/no-go（下游 `gap-voice-validation-scoring` / `-go-no-go`）；oracle-hotwords 是诊断上界、不可部署；CPU 延迟不代表生产。
- Bare-filename scan：`registry-bare-filename-scan.js --check` 在本工作区（无 `plugin/`）exit 1，pristine develop 同样 exit 1（known-sample `supervisor-bus-identity.sh` 缺失），属非 quay 树的 not-applicable，不是本任务的 bare-pin。

该轴仍暗,理由:本任务只新增 experiments/voice-model-validation/lfm3 只读 harness，未改动生产模块或依赖图。