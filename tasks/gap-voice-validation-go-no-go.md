---
id: gap-voice-validation-go-no-go
title: Voice 小模型验证：按预注册门槛裁决 go/no-go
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
  - gap-voice-validation-scoring
goal_ac: AC-531
---
## Proposal
对三个候选按 `PREREG.md` 的门槛做最终裁决：每个模型/臂给出 go、no-go 或 not-evaluated，并写清下一步。最终 CPU 运行已覆盖 LFM3-Omni/Audio、Qwen3-ASR 1.7B/0.6B、MOSS 0.9B 的 no-context、oracle-hotwords、project-index-hotwords 共 15 臂；权重/音频在仓库外，生产代码未改。裁决以 `scores.json` 与 `REPORT.md` 为唯一输入，不重新打分、不放宽门槛。

## Plan
1. `adjudicate.mjs` 读取 `scores.json`、`REPORT.md`、`PREREG.md`，逐臂输出 gate 与 verdict。
2. 写 `ADJUDICATION.md`，逐模型结论、关键读数、not-evaluated 清单、CPU 延迟边界与下一步建议。
3. `check-goal.mjs`（AC-531 criterion）断言 PREREG 早于输出、三模型 JSONL 存在、15 臂 × N=48、门槛未改、报告/裁决词汇齐全、生产路径零 diff、未新增音频/模型权重。
4. 缺资源或语义不可评时明确 not-evaluated，不伪造 go；本次语义轴因无固定 judge 为 not-evaluated。
5. 运行 check-goal 并记录 exit 0。

## AC
- [x] `node experiments/voice-model-validation/adjudicate.mjs --prereg experiments/voice-model-validation/PREREG.md --scores /data/home/yale/voice-validation-data/out/scores.json --report experiments/voice-model-validation/REPORT.md --out experiments/voice-model-validation/ADJUDICATION.md` exit 0，输出每个模型/臂的 go/no-go/not-evaluated。
- [x] `node experiments/voice-model-validation/check-goal.mjs --prereg experiments/voice-model-validation/PREREG.md --report experiments/voice-model-validation/REPORT.md` exit 0（AC-531 的 criterion）。
- [x] `ADJUDICATION.md` 含逐模型结论、关键读数、not-evaluated 清单、与 relay 的配对比较、CPU 延迟非生产代表声明。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；未新增音频/模型权重。
- [x] 任一必需臂不可评估时明确写“goal 未达成”的原因；本次所有臂 evaluated，但语义轴 not-evaluated，因此没有 go 结论。

## DoD
`ADJUDICATION.md` 基于真实 15 臂输出与 PREREG 门槛作出逐模型裁决；`check-goal.mjs` exit 0；生产路径零改动；raw 音频/模型在仓库外。最终结论是 mechanical no-go + semantic not-evaluated：当前参考层是 relay 记录输出而非独立金标，R1–R3 结构性失败，不能据此做生产替换。

## Touches
- tasks/gap-voice-validation-go-no-go.md
- experiments/voice-model-validation/adjudicate.mjs (new)
- experiments/voice-model-validation/check-goal.mjs (new)
- experiments/voice-model-validation/ADJUDICATION.md (new)

## Evidence
- CPU runtime: `/data/home/yale/voice-validation-runtime/venv` (Qwen) and `moss-venv` (MOSS); torch 2.16 CPU; no GPU.
- Final inputs: `/data/home/yale/voice-validation-data/out-final` — 8 JSONL files, 15 arms × 48 rows = 720 rows; all evaluated.
- `score.mjs` → 15 evaluated / 0 partial / 0 not-evaluated / 0 missing.
- `adjudicate.mjs` → 5 models × 3 tiers; all gate=no-go; semantic=not-evaluated.
- `check-goal.mjs` → PASS: PREREG before outputs; 15/15 evaluated N=48; thresholds unchanged; REPORT/ADJUDICATION contain all models and verdict vocabulary; production paths zero diff; no new audio/model weights.
- Decision: no candidate reads as go; do not replace `qwen3.8-omni-flash` on this run. Need independent human verbatim reference and a fixed semantic judge for a valid quality decision.
- LFM3/Qwen/MOSS weights and raw audio remain outside git; production code untouched.
