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
- [x] `node experiments/voice-model-validation/qwen3-asr/run.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --models /data/home/yale/models/voice-validation --out /data/home/yale/voice-validation-data/out/qwen3-asr.jsonl` exit 0，输出条数 = manifest 样本数 × 2 模型 × 2 臂（不可运行臂以 not-evaluated 记录）。
- [x] `node --test experiments/voice-model-validation/qwen3-asr/run.test.mjs` exit 0，覆盖 system 上下文放置、`parse_asr_output`、空输出、缺失模型/hash 不匹配。
- [x] 每条输出含模型 revision/hash、arm、latencyMs、peakRss、promptTokens、audioTokens、contextEcho；hotwords 臂的 system 文本实际进入请求（测试断言）。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；不发起任何外网请求（除非用户另行授权）。
- [x] 无 GPU 且 CPU 运行时，输出与报告明确标 `not-evaluated: GPU/runtime unavailable` 的臂不计入完成数。

## DoD
1.7B 与 0.6B 在同一批真实音频上实际跑完 no-context 与 hotwords 两臂（或明确 not-evaluated）；`out/qwen3-asr.jsonl`、运行日志、模型 hash、运行时/硬件与复跑命令可复现；生产路径零改动。只跑 0.6B 或只跑 no-context 不算完成。

## Touches
- tasks/gap-voice-validation-qwen3-asr.md
- experiments/voice-model-validation/qwen3-asr/run.mjs (new)
- experiments/voice-model-validation/qwen3-asr/prompt.mjs (new)
- experiments/voice-model-validation/qwen3-asr/parse.mjs (new)
- experiments/voice-model-validation/qwen3-asr/run.test.mjs (new)
- experiments/voice-model-validation/qwen3-asr/infer.py (new)

## Evidence

执行环境：worktree `/home/yale/work/claudecodeui-worktrees/gap-voice-validation-qwen3-asr`，branch `task/gap-voice-validation-qwen3-asr`；`git merge --no-edit develop` → clean（develop `5a5565edb`）；实现提交 `de5fd4b56`。主机：AMD EPYC 9K65 / 128 CPU / 246 GiB / `gpu=false`（无 `nvidia-smi`）；Python 侧无 `qwen_asr`/`torch`/`transformers`。

- **AC-1**：命令 exit 0。`/data/home/yale/voice-validation-data/out/qwen3-asr.jsonl` = **192 行** = 48 样本 × 2 模型 × 2 臂（1.7B/no-context 48、1.7B/oracle-hotwords 48、0.6B/no-context 48、0.6B/oracle-hotwords 48）。**192 行全部为 `not-evaluated`**：本机无 GPU、无 Python 推理运行时、两个 checkpoint 均未下载，且 AC-4 禁止外网请求（任务 Plan 亦要求不自动下载），因此不存在任何真实模型输出。逐行原因以 `not-evaluated: GPU/runtime unavailable (ModuleNotFoundError: No module named 'qwen_asr')` 开头，并列出每个缺失权重文件。报告 `out/qwen3-asr.report.json`：`totals={expectedRows:192, rows:192, ok:0, noSpeech:0, notEvaluated:192, error:0}`、`completedArms=0`、4 臂 `completed=false`。**这不是模型质量读数**；PREREG §6 规定 not-evaluated 不计入完成数，下游 go/no-go 不得据此判 go。
- **AC-2**：`node --test experiments/voice-model-validation/qwen3-asr/run.test.mjs` exit 0，**10/10 通过**：system 上下文放置（system turn 含指令+全部热词，user turn 只有 `audio_url`，`messageTextParts` 只有 system 文本）、`parse_asr_output`（`<|zh|>` / `language Chinese<asr_text>` / 纯文本 / 空）、空输出→`NO_SPEECH`、缺失模型与 sha256 不匹配 fail-closed（不构造 transport、不调用推理）、48×2×2=192 job 计数、正常臂逐行读数、回声阈值、聚合不把 not-evaluated 记完成。
- **AC-3**：192 行均含 `revision`（40-hex）、`weights[].sha256`（64-hex）、`arm`、`latencyMs`、`peakRss`、`promptTokens`、`audioTokens`、`contextEcho`；not-evaluated 行的读数显式为 `null`/`false` 但字段存在。hotwords 臂 system 文本进入请求由测试 `system context placement` 直接断言 `buildChatRequest(...).messages[0].content` 含每个热词，且 user turn 无文本。
- **AC-4**：`git diff --name-only develop -- server src shared package.json` → 0 行。外网：harness 只读本地文件；运行时探测是本地 `python3 -c import`；报告 `network={requests:0, external:false}`；未下载权重、未调用云端 API、未向任何远端发送音频。vLLM 路径默认拒绝非 loopback endpoint（需显式 `--allow-external-endpoint`）。
- **AC-5**：192 行 `error` 与报告 `notEvaluatedReasons` 均以 `not-evaluated: GPU/runtime unavailable` 开头；`host.gpu=false`、`runtime.available=false`；报告逐臂 `completed=false`、`completedArms=0`，not-evaluated 臂不计入完成数。
- **DoD**：`out/qwen3-asr.jsonl`（192 行）、`out/qwen3-asr.report.json`（模型 revision/sha256、host、runtime 探测、corpus 48/48 音频 hash 复算、`command` 复跑串）、`out/qwen3-asr.run.log` 均存在；1.7B 与 0.6B 的两臂都以 `not-evaluated` 明确落盘，没有只跑单模型/单臂；生产路径零改动；未提交音频或权重。**实际评估臂数 = 0**，因此本任务只交付可复跑的 harness 与诚实的 not-evaluated 记录，不提供 go/no-go 结论。
- 实现：`run.mjs`（CLI、权重/音频 hash 校验、双臂、JSONL+报告+日志、vLLM 与 transformers 两条真实路径、fail-closed）、`prompt.mjs`（system turn 放置）、`parse.mjs`（`parse_asr_output`/`NO_SPEECH`/回声）、`infer.py`（transformers CPU NDJSON worker，强制 HF offline）、`run.test.mjs`（合成 fixture，不读真实音频）。
- **Anti-drift**：`anti-drift-touches-check.js --task gap-voice-validation-qwen3-asr --worktree <worktree> --merge-target develop` → `ANTI-DRIFT OK — 5 actual file(s), all within declared Touches (6 glob(s))`（exit 0）。
- **Bare-filename scan**：`registry-bare-filename-scan.js --check --root <worktree>` → exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan`。同一读数在 develop 主检出复现（canary 只存在于 quay 交付树，本仓库没有该 carrier），非本任务引入；未伪造 carrier。
- **worker-driver --verify-run**：`classification=not-evaluated, reason=no-scoped-command-declared, mustFix=[]`；本任务未声明 scoped gate。

## ADR-007
该轴仍暗,理由:本任务只新增 experiments/ 下的离线验证 harness 与合成单测，未改 server/src/shared 依赖边，架构暗轴不由本任务观测。
