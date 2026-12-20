---
id: GOAL-068
title: Voxt 可移植机制验证：原生平台判定、Qwen3-ASR/MOSS ASR 上下文与本地 LLM 修订消融（Linux CPU）
status: achieved
kind: goal
origin: 用户 yale 2026-12-18 要求实际验证 Voxt；先核实官方实现/许可证/模型/Linux CPU 可运行性，区分原生 Apple
  优化与可移植机制，沿用 GOAL-066 的 48 样本与 relay/Qwen3-ASR/MOSS 对照，预注册并做 ASR 上下文与 LLM 修订消融。
activatedAt: 2026-12-18T04:45:09.095Z
statusLog:
  - at: 2026-12-18T05:55:16.171Z
    from: active
    to: achieved
    actor: goal-cli
    reason: ""
timeoutMs: 120000
---
## 背景

用户 yale 2026-12-18 要求实际验证 Voxt（https://www.sglang.io/blog/voxt-dictation）在当前 Linux CPU 环境中的可运行性，并沿用 GOAL-066 的冻结 voice-corpus 48 样本、manifest、评分与 relay/Qwen3-ASR/MOSS 对照。Voxt 官方是 macOS Apple silicon 应用，语音走 SGLang-Omni 的 MLX 原生 C++ runtime；本 goal 必须先把「原生 Voxt」与「可移植机制复现」分开，不能把模拟实现称作原生 Voxt。

## 范围

- 官方核实：仓库、commit、license、模型、构建脚本、平台限制、Voxt 的 ASR 上下文/流式/修订机制。
- 原生平台判定：在 Linux CPU 上实际执行官方构建入口，记录退出码与失败原因；若不可运行，给出可复现证据。
- 可移植复现：只使用本机现有外部运行时（Qwen3-ASR 1.7B/0.6B、MOSS-0.9B、llama.cpp b11960）与仓库外模型/音频；用 GOAL-066 同一批 48 样本做 ASR 上下文与本地 LLM 修订消融。
- 实验臂：原生 Qwen3-ASR（no-context）、ASR 上下文（project-index/oracle，沿用原口径）、Voxt 可运行配置的 portable 近似（Qwen3-ASR + 本地 Qwen3-4B 修订）、LLM 修订 no-dict/project-index/oracle 消融。
- 指标：原始 CER/WER、标识符保真、最终文本质量、幻觉/意图保留、延迟（全量、post-stop、RTF、CPU 线程/RSS）。没有真正流式时间戳时，只报告 batch post-stop，不声称 post-stop 优化。
- 生产路径零修改；raw 音频、references、模型权重、revision 输出全部在仓库外；不向任何新增第三方服务发送私有音频或文本。

## 非目标

- 不安装/运行 macOS 原生 Voxt，不伪造 Apple MLX/Metal 结果。
- 不把 portable Qwen3-ASR + LLM revision 冒充为 Voxt 原生实现；报告必须逐处标注。
- 不实现生产 ASR adapter、不改 voice settings/UI、不改 `dashscope-omni-relay` 默认行为。
- 不把 relay 记录输出当独立人工逐字金标；语义 judge 若同族/非独立必须标注。
- 不因无 GPU、无 macOS 或模型不可用而把未运行臂写成 done。

## 退出条件

1. 官方实现、commit、license、模型与 Linux/CPU 可运行性有可复核证据；原生 Voxt 与 portable 复现的边界写清。
2. 复用 GOAL-066 的 48 样本 manifest/references/context packs，PREREG 在任何新 revision 运行前冻结；hash 可复算。
3. 实际跑出 Qwen3-ASR 1.7B/0.6B、MOSS-0.9B 的 no-context/project-index/oracle ASR 输出与至少 no-dict/project-index/oracle LLM revision 输出；每行含 model revision、promptVersion、arm、latency、peak RSS 或明确 not-evaluated。
4. 统一评分报告含逐样本与聚合：CER/WER、标识符、最终文本质量、幻觉/意图保留、上下文回声、p50/p90、RTF、CPU 线程/资源；明确 batch post-stop 与无真正流式的限制。
5. 按预注册门槛逐配置给出 go/no-go 或 not-evaluated；缺资源不得放宽门槛。
6. 生产路径零改动；`git ls-files` 不新增音频/模型权重；raw 数据与模型都在仓库外；上传/外发为零。
7. 五个任务按 platform audit → prereg → harness → CPU run → scoring/adjudication 依赖完成；AC-541 criterion 通过。

## 任务

- gap-voxt-platform-audit
- gap-voxt-prereg-corpus
- gap-voxt-portable-harness
- gap-voxt-cpu-run
- gap-voxt-scoring-report