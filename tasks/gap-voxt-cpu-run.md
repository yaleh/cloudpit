---
id: gap-voxt-cpu-run
title: Voxt 验证：Linux CPU 上运行 36 配置 ASR context × LLM 修订消融
status: ready
labels:
  - gap
  - voxt
  - execution
parent: null
children: []
extra:
  schema: plan
depends_on:
  - gap-voxt-portable-harness
goal_ac: AC-541
---
## Proposal

在 Linux CPU 上实际运行 Voxt portable 消融：以 GOAL-066 的 48 样本 ASR 输出为输入，本地 Qwen3-4B-Instruct-2507 Q4_K_M 做 no-dict/project-index/oracle revision，产出 36 个配置 × 48 样本的逐样本 JSONL、运行元数据与资源读数。使用 `systemd-run --user` 独立 transient unit，避免会话退出杀进程；不向任何新增第三方服务发送音频或文本。

## Plan

1. 下载 `unsloth/Qwen3-4B-Instruct-2507-GGUF` 的 `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`（Apache-2.0）到 `/data/home/yale/models/voxt-validation/qwen3-4b-instruct-2507-gguf/`；记录 revision、sha256、bytes、license。模型不进 git。
2. 确认 llama.cpp b11960 `/data/home/yale/tools/llama-b11960/llama-server` 可启动；用 `--host 127.0.0.1 --port 18081 --threads 32 --threads-batch 32 --ctx-size 4096 --parallel 1`，记录 build、模型 hash、RSS、线程。
3. 以 `systemd-run --user --unit=voxt-revision-cpu` 运行 `run-revision.mjs`：3 ASR 模型 × 3 ASR context × 4 revision 模式 = 36 配置 × 48 样本；raw 直接复制 ASR 文本，其余调用本地 revision API。
4. 运行 `context-probe.mjs`：Qwen3-ASR 1.7B 的 4 个样本，no-context/project-index/oracle 三档，保存 system 文本、输出、latency、RSS；证明 context 进入 ASR system turn，且输出有差异。
5. 写 `out/REVISION-final.jsonl`、`out/REVISION-final.report.json`、`out/REVISION-final.run.json`、`out/context-probe.jsonl`、运行日志；每行含 sampleId/asrModel/asrContext/revisionMode/asrRevision/revisionModelSha256/promptVersion/arm/text/latencyMs/peakRss/error。
6. 若 llama.cpp 或模型不可运行，按 not-evaluated 记录原因，不伪造输出；CPU 延迟与 RSS 作为非生产读数。

## AC

- [x] Qwen3-4B GGUF 文件存在且 sha256/bytes 与下载记录一致；license Apache-2.0；模型不在 git。
- [x] `systemd-run --user --unit=voxt-revision-cpu-final` 实际执行完成，`systemctl --user show` 记录 unit 状态、CPU time、peak memory；退出码 0。
- [x] `REVISION-final.jsonl` 行数 = 36 配置 × 48 样本（1728），含 3 个 ASR 模型、3 个 ASR context、4 个 revision 模式；`REVISION-final.report.json` 的 counts 与行数一致。
- [x] `context-probe.jsonl` 含 no-context/project-index/oracle 的 system 文本、输出、latency；no-context 不含热词，project-index/oracle 含对应热词；输出差异记录在报告中。
- [x] 运行元数据含 llama.cpp build、模型 revision/hash、线程数、峰值 RSS、复跑命令、host CPU；明确 CPU 非生产。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；未新增音频/权重；无外发请求。

## DoD

36×48 逐样本输出与 probe 落盘；systemd unit 日志与资源读数可复核；失败臂有 not-evaluated 原因；生产路径零改动。只写脚本不跑真实输出不算完成。

## Touches

- tasks/gap-voxt-cpu-run.md
- experiments/voxt-validation/run-revision.mjs (new)
- experiments/voxt-validation/context-probe.mjs (new)

## Evidence

- Model: `unsloth/Qwen3-4B-Instruct-2507-GGUF` @ `a06e946bb6b655725eafa393f4a9745d460374c9`, Apache-2.0; file `Qwen3-4B-Instruct-2507-Q4_K_M.gguf`, bytes `2497281120`, sha256 `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`; outside git.
- Runtime: llama.cpp b11960 `8642541b2`, 32 threads, ctx 4096, loopback `127.0.0.1:18081`; unit `voxt-revision-cpu-final.service`, 14h25m CPU time, 4.9G memory peak, exit 0.
- Output: `/data/home/yale/voice-validation-data/out/REVISION-final.jsonl` **1728 rows = 36 configs × 48 samples**; `REVISION-final.report.json` counts match; all rows evaluated, 0 not-evaluated.
- Context probe: `/data/home/yale/voice-validation-data/out/context-probe.jsonl` 12 rows = 4 samples × 3 tiers; 4/4 samples have ≥2 distinct outputs; no-context system lacks project/oracle hotwords, project/oracle contain their packs; unit runtime 4m58s, 4h19m CPU, memory peak 512K (reported cgroup).
- First full run was truncated by a concurrent worker restarting `voxt-revision-cpu.service --fresh`; reran on unique `voxt-revision-cpu-final` output, preserving 1728 rows. MOSS arm-label mapping bug fixed (`no-hotwords`/`hotwords` -> contexts) and regression test added.
- Production paths zero diff; no audio/weights added; no external service received audio/text.
