---
id: GOAL-066
title: Voice input 小模型验证：LFM3 / Qwen3-ASR / MOSS 在真实语音与上下文条件下的可用性
status: achieved
kind: goal
origin: 用户 2026-12-17 会话决定：先不修改生产代码，用最近 voice input 历史验证
  LFM3-Omni/Audio-2B、Qwen3-ASR 0.6B/1.7B、MOSS-Transcribe-Diarize 0.9B
  的识别与上下文能力，并建立 quay goal/tasks 执行。研究依据：本轮对最近 3 个月小模型、项目 voice-data
  记录、dashscope-omni-relay 实际调用形式的检查。
activatedAt: 2026-12-17T02:57:24.793Z
statusLog:
  - at: 2026-12-17T18:32:22.417Z
    from: active
    to: achieved
    actor: goal-cli
    reason: ""
timeoutMs: 120000
---
## 背景
当前 voice input 的最近实际使用是 `dashscope-omni-relay` 调用 `qwen3.8-omni-flash`：浏览器上传 WAV，服务端代理到 DashScope compatible-mode chat completions，system 放 relay 指令与可选 context，user 只放 `input_audio`。最近 30 天 33 条记录全部为该 provider；最近 7 天 9 条，p50 约 2.95s、p90 约 7.3s。现在要验证三个候选是否能作为本地/可替换方案：LFM3-Omni/Audio-2B（形态最接近）、Qwen3-ASR 1.7B/0.6B（ASR 时上下文最好）、MOSS-Transcribe-Diarize 0.9B（hotword prompt 可用），并按预注册门槛给出 go/no-go。

## 范围
- 只用本项目最近真实语音历史（`~/.cloudpit/voice-data` / `voice-capture` / `server.log`）加既有 TTS/金标语料做离线验证。
- 三个候选各自用同一批音频与同一套打分；不修改 `server/`、`src/`、`shared/`、`package.json` 等生产面。
- 模型权重、原始音频、逐字参考与最终文本一律放仓库外；仓库只保留 hash-only manifest、harness、合成 fixture、聚合报告。
- 允许 CPU 质量验证；若 Qwen3/MOSS 需要 GPU 而本机没有，相关臂标 `not-evaluated` / `needs-human`，不得写成 done。

## 非目标
- 不在本 goal 内新增生产 ASR adapter、不改 voice settings/UI、不改 `dashscope-omni-relay` 默认行为。
- 不重新向云端发送音频；当前 relay 基线使用已记录输出。若需重放云端，必须单独获得用户授权并计费。
- 不承诺某个候选一定替代 qwen3.8-omni-flash；结论可以是 no-go 或仅作离线 fallback。

## 退出条件
1. 语料/参考/上下文档位/指标/门槛已在首次模型运行前冻结到 `PREREG.md`；manifest 中音频 hash 可复算。
2. 三个模型在同一批样本上产出可复跑 JSONL；每个记录含模型 revision/hash、量化、promptVersion、arm、延迟/内存（或明确 not-evaluated）。
3. 统一打分报告包含逐样本与聚合读数：CER/WER、标识符保真、有害错误、语义 ✅/◐/❌、上下文回声、p50/p90；并明确 CPU 延迟不代表生产。
4. 按预注册门槛逐模型给出 go/no-go 或 not-evaluated；缺资源不得放宽门槛。
5. 生产路径零改动；`git ls-files` 不含音频/模型权重；raw 数据与模型都在仓库外。
6. 六个任务按依赖完成：语料 → 三个模型 → 打分 → 裁决。

## 任务
- gap-voice-validation-corpus-prereg
- gap-voice-validation-lfm3
- gap-voice-validation-qwen3-asr
- gap-voice-validation-moss
- gap-voice-validation-scoring
- gap-voice-validation-go-no-go