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
- [ ] `node experiments/voice-model-validation/select-corpus.mjs --voice-data ~/.cloudpit/voice-data --manifest experiments/voice-model-validation/manifest/voice-corpus.json --data-root /data/home/yale/voice-validation-data` exit 0，manifest 含 ≥40 条样本、每条有 sha256/duration/tags，且不含原始转写文本。
- [ ] `node --test experiments/voice-model-validation/tests/manifest.test.mjs` exit 0，覆盖 hash 复算、字段完整性、无原始文本、model manifest 外部路径。
- [ ] `node experiments/voice-model-validation/check-prereg.mjs --prereg experiments/voice-model-validation/PREREG.md --out-root /data/home/yale/voice-validation-data/out` exit 0，断言 PREREG 含样本/臂/指标/门槛，且没有早于 PREREG 的模型输出。
- [ ] `test -z "$(git ls-files | grep -E '\.(wav|mp3|gguf|safetensors|bin)$')"`；`stat -c '%a' /data/home/yale/voice-validation-data` 为 700；`git diff --name-only develop -- server src shared package.json` 为空。
- [ ] `git log -1 --format=%ct -- experiments/voice-model-validation/PREREG.md` 早于任何模型输出文件的 mtime（无输出时 check-prereg 明确报告“no model output yet”）。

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