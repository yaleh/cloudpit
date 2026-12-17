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
对三个候选按 `PREREG.md` 的门槛做最终裁决：每个模型/臂给出 go、no-go 或 not-evaluated，并写清下一步（进入生产 adapter / 仅离线 fallback / 停止）。不修改生产代码，不放宽门槛，不把缺 GPU/缺模型/缺参考写成通过。裁决以打分任务的逐样本与聚合读数为唯一输入；relay 基线使用已记录输出，不重新向云端发音频。

## Plan
1. `adjudicate.mjs` 读取 `PREREG.md`、`scores.json`、`REPORT.md`，逐模型/臂对照预注册门槛；任何门槛被改写就 fail-closed。
2. 对每个候选输出：go / no-go / not-evaluated + 理由 + 关键读数（CER、标识符保真、有害错误、语义、上下文增益、p90/内存）。
3. 写 `ADJUDICATION.md`：逐模型结论、与当前 relay 的配对比较、数据/上下文/CPU 延迟边界、是否建议生产 adapter。
4. 实现 `check-goal.mjs`（AC-531 criterion）：断言 PREREG 早于首个输出、三模型 JSONL 存在、报告有 go/no-go/not-evaluated、没有放宽门槛、生产路径零 diff、raw 音频/模型不在 git。
5. 缺资源时把对应臂标 not-evaluated，goal 不判 achieved；任务保持未完成或 needs-human，不伪造结论。

## AC
- [ ] `node experiments/voice-model-validation/adjudicate.mjs --prereg experiments/voice-model-validation/PREREG.md --scores /data/home/yale/voice-validation-data/out/scores.json --report experiments/voice-model-validation/REPORT.md --out experiments/voice-model-validation/ADJUDICATION.md` exit 0，输出每个模型/臂的 go/no-go/not-evaluated。
- [ ] `node experiments/voice-model-validation/check-goal.mjs --prereg experiments/voice-model-validation/PREREG.md --report experiments/voice-model-validation/REPORT.md` exit 0（AC-531 的 criterion）。
- [ ] `ADJUDICATION.md` 含逐模型结论、关键读数、not-evaluated 清单、与 relay 的配对比较、CPU 延迟非生产代表声明。
- [ ] `git diff --name-only develop -- server src shared package.json` 为空；`git ls-files` 不含音频/模型权重。
- [ ] 若任一必需臂是 not-evaluated，`ADJUDICATION.md` 明确写“goal 未达成”的原因；不得把它写成 go。

## DoD
`ADJUDICATION.md` 基于真实三模型输出与 PREREG 门槛作出逐模型裁决；`check-goal.mjs` exit 0 且证据可复跑；生产路径零改动；raw 音频/模型在仓库外。只写结论不跑 check-goal 不算完成。

## Touches
- tasks/gap-voice-validation-go-no-go.md
- experiments/voice-model-validation/adjudicate.mjs (new)
- experiments/voice-model-validation/check-goal.mjs (new)
- experiments/voice-model-validation/ADJUDICATION.md (new)