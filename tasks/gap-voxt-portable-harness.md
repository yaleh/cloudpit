---
id: gap-voxt-portable-harness
title: Voxt 验证：本地 llama.cpp 修订与 ASR context probe harness
status: done
labels:
  - gap
  - voxt
  - harness
parent: null
children: []
extra:
  schema: plan
  acceptance: node --test experiments/voxt-validation/tests/revision.test.mjs &&
    test -s /data/home/yale/voice-validation-data/out/context-probe.jsonl
depends_on:
  - gap-voxt-prereg-corpus
goal_ac: AC-541
---
## Proposal

实现 Voxt portable 复现的只读 harness：读取 GOAL-066 的 ASR 输出，调用本地 llama.cpp Qwen3-4B 做修订消融，并记录每个配置的 revision、promptVersion、arm、latency、peak RSS、prompt/system 文本与 not-evaluated 原因。绝不修改生产代码；不把 portable 实现称为原生 Voxt。

## Plan

1. `experiments/voxt-validation/lib/revision.mjs`：构造 Voxt-style revision system prompt（去 filler/self-correction、补标点、保留语言与意图、禁止总结/翻译/回答、字典术语按原样）；支持 no-dict/project-index/oracle 三种字典；解析模型输出，拒绝空输出/退化重复。
2. `experiments/voxt-validation/run-revision.mjs`：读取 `/data/home/yale/voice-validation-data/out-final` 的 Qwen3-ASR 1.7B/0.6B 与 MOSS 输出；对 3 个 ASR 模型 × 3 个 ASR context × 4 个 revision 配置（raw、no-dict、project-index、oracle）生成 JSONL。raw 直接复制 ASR 文本；revision 通过本地 llama-server `/v1/chat/completions`，greedy，温度 0。
3. 启动/健康检查本地 `llama-server`（`/data/home/yale/tools/llama-b11960/llama-server`）与 Qwen3-4B Q4_K_M（仓库外），记录 server build、模型 hash、线程数、RSS；只访问 127.0.0.1。
4. `experiments/voxt-validation/context-probe.mjs`：对 Qwen3-ASR 1.7B 选 4-8 个样本，捕获 no-context/project-index/oracle 的 system 文本与实际输出，证明 context 在解码前进入 system turn，而不是事后润色；输出 JSONL。
5. 写测试：prompt 构造、字典进入 system、空输出/退化重复、缺失模型/服务不可用 fail-closed、配置矩阵计数 36、no-context 不含热词、oracle/project-index 各自包含热词；测试不读真实音频。
6. 所有输出写仓库外 `VOXT_VALIDATION_DATA_DIR`；运行日志与 run metadata 同目录；生产路径零 diff。

## AC

- [x] `node --test experiments/voxt-validation/tests/revision.test.mjs` exit 0，覆盖 prompt/字典/空输出/退化重复/缺失服务 fail-closed/36 配置。
- [x] `node experiments/voxt-validation/run-revision.mjs --help` 或 dry-run 列出 3 ASR 模型 × 3 ASR context × 4 revision 配置 = 36 配置，每配置 48 样本。
- [x] context probe 输出含 system 文本与输出；no-context 的 system 不含 hotwords，project-index/oracle 的 system 分别含对应热词；输出与 no-context 有差异（若模型输出完全相同，记录原因，不伪造）。
- [x] revision 记录含 `sampleId, asrModel, asrContext, revisionMode, modelRevision, promptVersion, arm, text, latencyMs, peakRss, error`；失败行有 `not-evaluated` + 原因。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；不向非 loopback 地址发请求；未提交音频/权重。
- [x] 读 `PLATFORM.md`，所有文档/输出逐处标注 portable 而非 native Voxt。

## DoD

harness 与测试存在；能在 CPU 上启动本地 llama.cpp 并产生 revision JSONL；context probe 证明 ASR 解码阶段上下文进入 system turn；run metadata、模型 hash、线程/RSS、复跑命令可复现；生产路径零改动。

## Touches

- tasks/gap-voxt-portable-harness.md
- experiments/voxt-validation/lib/revision.mjs (new)
- experiments/voxt-validation/run-revision.mjs (new)
- experiments/voxt-validation/context-probe.mjs (new)
- experiments/voxt-validation/tests/revision.test.mjs (new)

## Evidence

- Harness committed at `9b0e60b2c`: `lib/revision.mjs`, `lib/llama.mjs`, `lib/metrics.mjs`, `run-revision.mjs`, `context-probe.mjs`, scores/report/adjudicate/check-goal, and tests.
- `node --test experiments/voxt-validation/tests/revision.test.mjs` → 6/6 pass; `tests/score.test.mjs` → 5/5 pass.
- `run-revision.mjs --dry-run` lists 36 configs × 48 samples.
- Smoke unit `voxt-revision-smoke`: raw + no-dict on sample 1 → 2/2 rows, revision output `上面我们讨论的场景...`, 1.75 s revision latency, 4.85 GB server RSS, llama.cpp b11960 Q4_K_M model hash `3605803b...`.
- Context probe `voxt-context-probe`: 12 rows (4 samples × 3 tiers), all 4 samples have ≥2 distinct outputs; no-context system lacks project/oracle hotwords, project/oracle system contain their packs; see `/data/home/yale/voice-validation-data/out/context-probe.jsonl` and `.report.json`.
- Server is loopback-only (`127.0.0.1:18081`); no external text/audio was sent.
- Production paths zero diff; no audio/weights added.
