---
id: gap-voice-validation-scoring
title: Voice 小模型验证：统一打分、配对比较与报告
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
  - gap-voice-validation-lfm3
  - gap-voice-validation-qwen3-asr
  - gap-voice-validation-moss
goal_ac: AC-531
---
## Proposal
把三个模型输出的 JSONL 放到同一套打分与报告里，回答“识别能力 + 上下文是否真的有用”，不修改生产代码。复用项目已出货的只读量具（`identifierFidelity`、semantic judge、voice-phase0 口径）而不是另造一套；spec 里明确 CPU 延迟不代表生产，not-evaluated 臂不参与 go/no-go。报告必须逐样本在前、聚合在后，并给 N/置信区间，避免用单个百分比外推。

## Plan
1. 定义统一样本键与规范化：全半角、标点、空白、数字写法；中文 CER 按字符，英文 WER 按词；标识符单独切分。
2. `score.mjs` 读取 lfm3/qwen3/moss JSONL + 冻结参考，计算 CER/WER、标识符逐字保真、有害错误率、语义 ✅/◐/❌、上下文回声/误插、p50/p90、峰值内存；缺失臂标 `not-evaluated`。
3. `report.mjs` 生成逐样本表 + 每模型/臂聚合 + 与当前 relay 已记录输出的配对比较；CPU 延迟单列“非生产代表”。
4. 用合成 fixture 写测试：中文 CER、英文 WER、标识符保真、上下文回声、空输出、缺失臂、阈值不放宽；测试不读真实音频。
5. 报告显式列出数据/模型边界：最近 voice-data 未保存 context，oracle/project-index 是重建；relay 基线来自已记录输出而非重放。

## AC
- [ ] `node --test experiments/voice-model-validation/tests/score.test.mjs` exit 0，覆盖 CER/WER、标识符保真、上下文回声、空输出、缺失臂。
- [ ] `node experiments/voice-model-validation/score.mjs --manifest experiments/voice-model-validation/manifest/voice-corpus.json --inputs /data/home/yale/voice-validation-data/out --references /data/home/yale/voice-validation-data/references.json --out /data/home/yale/voice-validation-data/out/scores.json` exit 0，每个模型/臂都有逐样本读数或 not-evaluated。
- [ ] `node experiments/voice-model-validation/report.mjs --scores /data/home/yale/voice-validation-data/out/scores.json --prereg experiments/voice-model-validation/PREREG.md --out experiments/voice-model-validation/REPORT.md` exit 0，报告含逐样本表、聚合、N、p50/p90 与“CPU 延迟非生产代表”声明。
- [ ] 报告显式写明 context 重建/oracle 的性质；不把 relay 记录输出当逐字金标。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空。

## DoD
`REPORT.md` 与 `scores.json` 由真实三模型输出生成；逐样本可追溯，聚合可复算；缺失/不可运行臂标 not-evaluated 而不是 0 分；生产路径零改动。只写打分脚本不跑真实输出不算完成。

## Touches
- tasks/gap-voice-validation-scoring.md
- experiments/voice-model-validation/score.mjs (new)
- experiments/voice-model-validation/report.mjs (new)
- experiments/voice-model-validation/normalize.mjs (new)
- experiments/voice-model-validation/tests/score.test.mjs (new)
- experiments/voice-model-validation/REPORT.md (new)