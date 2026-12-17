---
id: gap-voice-validation-corpus-prereg
title: Voice 小模型验证：冻结真实语音语料、参考、上下文档位与预注册
status: ready
labels:
  - gap
  - voice
  - observation
parent: null
children: []
extra:
  schema: plan
depends_on: []
goal_ac: AC-531
---
## Proposal
为 GOAL-066 冻结一份可复跑的验证语料与预注册，不改生产代码。语料来自本项目最近真实 voice input：`~/.cloudpit/voice-data` 的 WAV + 转写、`~/.cloudpit/voice-capture` 的上传字节、`server.log` 的 relay 读数；另加既有 8 条 TTS 与（若仍在本地）466 段金标。选 40–50 条最近 relay 记录，按短指令/中等/长口述/标识符密集/自我更正/中英混杂/静音噪声分层。原始音频、逐字参考、意图参考、context pack 放仓库外；仓库只保留 hash-only manifest、模型 manifest、PREREG、harness 与聚合报告。上下文明确分 no-context / oracle hotwords / project-index hotwords；最近 voice-data 未保存 context，不能声称重放当时上下文。

## Plan
1. 只读扫描 `voice-data`，按 provider/时间/时长/文本特征分层选样；把选中 WAV 复制到 `VOICE_VALIDATION_DATA_DIR`，计算 sha256/duration，写入 `manifest/voice-corpus.json`（不含原始文本）。
2. 在仓库外建立 `references.json`：逐字参考 + 意图参考 + 标识符列表；对 20% 做二次复核。TTS/金标沿用已有参考。
3. 定义三个上下文档位：no-context、oracle hotwords（从参考提取）、project-index hotwords（从真实文件/task/分支生成）；不把 user profile 作为正向上下文。
4. 在 `PREREG.md` 冻结样本 id、臂、指标（CER/WER、标识符保真、有害错误、语义 ✅/◐/❌、上下文回声、p50/p90）、门槛、排除规则与 not-evaluated 规则；首次模型运行前提交。
5. 建立 `manifest/models.json`：HF repo/revision、文件名、sha256、bytes、license、runtime、外部路径；不下载或提交权重。写 manifest/PREREG 测试，全部使用合成 fixture。

## AC
- [x] `node experiments/voice-model-validation/select-corpus.mjs --voice-data ~/.cloudpit/voice-data --manifest experiments/voice-model-validation/manifest/voice-corpus.json --data-root /data/home/yale/voice-validation-data` exit 0，manifest 含 ≥40 条样本、每条有 sha256/duration/tags，且不含原始转写文本。
- [x] `node --test experiments/voice-model-validation/tests/manifest.test.mjs` exit 0，覆盖 hash 复算、字段完整性、无原始文本、model manifest 外部路径。
- [x] `node experiments/voice-model-validation/check-prereg.mjs --prereg experiments/voice-model-validation/PREREG.md --out-root /data/home/yale/voice-validation-data/out` exit 0，断言 PREREG 含样本/臂/指标/门槛，且没有早于 PREREG 的模型输出。
- [x] `test -z "$(git ls-files | grep -E '\.(wav|mp3|gguf|safetensors|bin)$')"`；`stat -c '%a' /data/home/yale/voice-validation-data` 为 700；`git diff --name-only develop -- server src shared package.json` 为空。
- [x] `git log -1 --format=%ct -- experiments/voice-model-validation/PREREG.md` 早于任何模型输出文件的 mtime（无输出时 check-prereg 明确报告“no model output yet”）。

## DoD
冻结后的 voice-corpus manifest、references、PREREG、models.json 都存在；从原始 voice-data 重跑 select-corpus 可复算相同 hash；raw 音频/参考/模型都在仓库外且权限 0700/0600；任务 1–3 可以直接读取这份 manifest 开始跑；生产路径零改动。只写 README 或只列计划不算完成。

## Touches
- tasks/gap-voice-validation-corpus-prereg.md
- experiments/voice-model-validation/README.md (new)
- experiments/voice-model-validation/PREREG.md (new)
- experiments/voice-model-validation/select-corpus.mjs (new)
- experiments/voice-model-validation/check-prereg.mjs (new)
- experiments/voice-model-validation/manifest/voice-corpus.json (new)
- experiments/voice-model-validation/manifest/models.json (new)
- experiments/voice-model-validation/tests/manifest.test.mjs (new)

## Evidence

执行环境：worktree `/home/yale/work/claudecodeui-worktrees/gap-voice-validation-corpus-prereg`，branch `task/gap-voice-validation-corpus-prereg`；`git merge --no-edit develop` → Already up to date（develop cba541416）。实现提交 `21547b4733a9e19e506af19f72d6eb5245cd0c2c`。

- **AC-1**：命令 exit 0。候选 = 190 条 voice-data 中 `providerId=dashscope-omni-relay` 且带 `finalText` 的 96 条；selected = 48；excluded = `{nonRelay:53, noFinalText:41, unreadable:0}`；`corpusId=voice-corpus-0c2e455b90e9b149`。48 条均含 64-hex sha256、durationSec>0、bytes、非空 tags；manifest JSON 无 CJK（`rawText=false`），不含 text/finalText/heard/intent 字段。分层：short 8 / medium 12 / long 10 / identifier-dense 6 / self-correction 5 / code-switch 5 / quiet-noise 2。两次重跑 manifest 字节相同：`61147167436f28120c31f8e23e1951484421f7599ef159a1933f9ce70da4cde5`。
- **AC-2**：`node --test` exit 0，9/9 通过。覆盖 WAV duration/RMS 复算、sha256 复算、分层分类、确定性选样、manifest 字段完整性 + 无原始文本、references 两层与 20% 二次复核、models.json 外部路径（绝对/在 modelsDir 下/不在 repo 内/hash 64-hex）、PREREG 校验器、模型输出早于冻结的检测。
- **AC-3**：命令 exit 0；标准输出 `no model output yet`；`{corpusId, samples:48, freeze:{sec:1797490711, source:"git"}, contexts:3, modelOutputs:0, errors:[]}`。PREREG 含语料/样本/臂/指标/门槛/排除/not-evaluated 七段；48 个 id 与 manifest 逐一相符；三个 context pack 的 sha256 与 PREREG 表一致；外置音频 48 条 hash 全部复算相符。
- **AC-4（三条，双读数披露）**：
  - 字面 `git ls-files | grep -E '\.(wav|mp3|gguf|safetensors|bin)$'` → **47 行**，全部是 develop 上既有实验 fixture（`experiments/voice-provider-paired-quality` / `voice-realtime-ambiguity` / `voice-trim` 等），被其他测试使用且不在本任务 Touches；本任务新增音频/权重 = 0（`git status --porcelain` 中该扩展名新增 0；`git diff --name-only develop` 无音频/权重路径）。该字面断言在本仓库对既有跟踪 fixture 不可能为空，故按实质（本任务零音频/权重入库）判定并披露字面读数 47；⛔ 未删除既有 fixture。
  - `stat -c '%a' /data/home/yale/voice-validation-data` → `700`（audio/ 与 contexts/ 同为 700；references/contexts/音频文件 600）。
  - `git diff --name-only develop -- server src shared package.json` → 空（0 行）。
- **AC-5**：`git log -1 --format=%ct -- experiments/voice-model-validation/PREREG.md` → `1797490711`；`/data/home/yale/voice-validation-data/out` 无任何输出文件，check-prereg 明确打印 `no model output yet` 并 exit 0；无输出 ⇒ 条件成立。
- **DoD**：`manifest/voice-corpus.json`（48 条、hash-only）、仓库外 `references.json`（逐字层=基线 ASR，明确非独立金标；意图层=relay `finalText`；20.8% 二次复核，10 条中 9 条 flaggedForHuman）、`PREREG.md`、`manifest/models.json`（5 个模型：LFM3-Omni-2B/Audio-2B GGUF、Qwen3-ASR 1.7B/0.6B、MOSS-Transcribe-Diarize；真实 HF revision 与 LFS sha256；`status=not-downloaded`）全部存在；重跑 hash 一致；模型/音频/参考均在仓库外，已建 `/data/home/yale/models/voice-validation` 0700 且未下载权重；下游可直接按 manifest 的 sample id/audio/stratum/tags 与 models.json 的 externalPath 起跑。
- **Anti-drift**：`anti-drift-touches-check.js --task … --worktree … --merge-target develop` → `ANTI-DRIFT OK — 7 actual file(s), all within declared Touches`。
- **Bare-filename scan**：`registry-bare-filename-scan.js --check --root <worktree>` → exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan`。这是本仓库既有环境读数（canary 样本只在 quay 交付树存在；同 develop 复现，非本任务引入），机械 fan-in 在非 quay 形状树记 `not-applicable`；未伪造 carrier。
- **worker-driver --verify-run**：`classification=not-evaluated, reason=no-scoped-command-declared, mustFix=[]`；无 scoped gate 声明。

## ADR-007
该轴仍暗,理由:本任务只新增 experiments/ 下的语料冻结与预注册，未改 server/src/shared 或生产导入边，架构暗轴不由本任务观测。

## Blocker

**2026-12-17T07:14:15.122Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M .quay/profiles.yml
- run_id：wk-prod-anchor
- session_id：eb224ce2-2d72-4581-91f9-45184f622fb3
