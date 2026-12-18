---
id: gap-voxt-prereg-corpus
title: Voxt 验证：冻结 48 样本、ASR 上下文与 LLM 修订消融的预注册
status: done
labels:
  - gap
  - voxt
  - prereg
parent: null
children: []
extra:
  schema: plan
  acceptance: node --test experiments/voxt-validation/tests/prereg.test.mjs &&
    node experiments/voxt-validation/check-prereg.mjs --prereg
    experiments/voxt-validation/PREREG.md --out-dir
    /data/home/yale/voxt-validation-data/out
depends_on:
  - gap-voxt-platform-audit
goal_ac: AC-541
---
## Proposal

在任何新的 Voxt portable 修订运行前，冻结实验设计：复用 GOAL-066 的 48 样本 manifest/references/context packs，定义 ASR 上下文与 LLM 修订的完整消融矩阵、指标、门槛、not-evaluated 规则和原生/portable 边界。PREREG 必须早于新 revision 输出；raw 音频/参考/权重继续放仓库外。

## Plan

1. 复用 `/data/home/yale/voice-validation-data` 的 `manifest/voice-corpus.json`、`references.json`、`contexts/{no-context,project-index-hotwords,oracle-hotwords}.json`；记录 sha256。
2. 定义 ASR 模型：`qwen3-asr-1.7b`、`qwen3-asr-0.6b`、`moss-transcribe-diarize-0.9b`；ASR context 三档沿用 GOAL-066：no-context / project-index-hotwords / oracle-hotwords。
3. 定义 Voxt portable 修订模型：`Qwen3-4B-Instruct-2507-Q4_K_M`（llama.cpp b11960，本地 CPU），promptVersion `voxt-portable-revision-v1`；明确它不是原生 Voxt MLX runtime。
4. 定义 revision 消融：`raw`（不修订）、`revision-no-dict`、`revision-project-index`、`revision-oracle`；与 3 个 ASR 模型 × 3 个 ASR context 做全 factorial（36 个配置）。
5. 指标与门槛：原始 CER/WER 相对 relay verbatim；标识符逐字保真；最终文本质量（revision vs raw 的 intent token F1、内容保留率）；幻觉/意图保留（新增内容 token 率、数字/标识符凭空插入、否定/意图漂移）；上下文回声；p50/p90/RTF/峰值 RSS。
6. 预注册规则：oracle 是诊断上界不可部署；只有 project-index 提高标识符保真且不增加有害错误/回声才算可部署上下文增益；无真正流式时间戳时只报 batch post-stop，不声称 post-stop 优化；语义 judge 若同族/非独立必须标注。
7. 写 `experiments/voxt-validation/PREREG.md`，提交后才允许 revision 输出。

## AC

- [x] `experiments/voxt-validation/PREREG.md` 含语料/参考/上下文/ASR 模型/revision 模型/36 配置/指标/门槛/not-evaluated/边界九节。
- [x] manifest、references、三个 context pack 的 sha256 与 GOAL-066 冻结值一致，可由仓库外数据根复算。
- [x] PREREG 明确 oracle 不可部署、project-index 是可部署近似；明确 native Voxt 与 portable 复现不是同一实现。
- [x] 门槛包含：revision 相对 raw 的 CER 不恶化 >0.02、标识符不下降 >0.05、有害错误不增加 >2 个百分点、意图/内容保留有下限、幻觉新增 token 率上限；缺任一要求即 no-go。
- [x] `git log -1 --format=%ct -- experiments/voxt-validation/PREREG.md` 早于任何新 revision 输出；无输出时检查器报告 no revision output。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；未新增音频/权重。

## DoD

PREREG 在任何 revision 运行前提交；48 样本和 context hash 可复算；36 配置与门槛可被评分脚本直接读取；native/portable 边界写清。只写设计说明不算完成。

## Touches

- tasks/gap-voxt-prereg-corpus.md
- experiments/voxt-validation/PREREG.md (new)
- experiments/voxt-validation/check-prereg.mjs (new)
- experiments/voxt-validation/tests/prereg.test.mjs (new)

## Evidence

- AC1: `experiments/voxt-validation/PREREG.md` 九节齐全（第 1–9 节），`check-prereg.mjs` 校验 `sections=9` 通过。
- AC2: 五个冻结输入 sha256 逐一复算一致——manifest `61147167…4cde5`、references `5c710cb1…c127`、no-context `c8608f3a…2a79`、project-index `05fa70c3…de35`、oracle `11cd3a87…369b`；`check-prereg.mjs` 以 `hashes=5` PASS。
- AC3: PREREG 第 2 节写 `No native Voxt arm is claimed` 且 portable 是 `not MLX, not the Voxt app`；第 4/5 节标 oracle 为 `not deployable`、project-index 为 `deployable approximation`。
- AC4: 第 8 节门槛逐条落地——CER 恶化 ≤0.02、标识符下降 ≤0.05、有害错误 ≤2pp、内容保留 ≥0.80、幻觉 token ≤2%、intent F1 ≥0.80 且 ≥raw−0.05；第 8 条缺失即 `not-evaluated`。
- AC5: `git log -1 --format=%ct -- experiments/voxt-validation/PREREG.md` = `1797569345`（2026-12-18 12:49:05 +0800）；检查器输出 `"revisionOutput": "absent"`，无 revision 输出。
- AC6: `git diff --name-only develop -- server src shared package.json` 为空；本分支 diff 仅 `tasks/gap-voxt-prereg-corpus.md`，未新增音频/权重。

验证命令（worktree 内实跑）：

```
node --test experiments/voxt-validation/tests/prereg.test.mjs   # 2 pass / 0 fail
node experiments/voxt-validation/check-prereg.mjs --prereg experiments/voxt-validation/PREREG.md --out-dir /data/home/yale/voxt-validation-data/out
# check-prereg: PASS { sections: 9, hashes: 5, matrix: 36, revisionOutput: "absent" }
```

- 该轴仍暗,理由:本任务只新增 experiments/voxt-validation 下的预注册文档与只读校验脚本，未触碰 server/src/shared/package.json 的模块依赖面，L_D/L_G 无可测架构读数。

- PREREG committed at `1827dfb1d`; 48-sample corpus and five frozen inputs hashed in `PREREG.md` §1.
- `node --test experiments/voxt-validation/tests/prereg.test.mjs` → 2/2 pass.
- `node experiments/voxt-validation/check-prereg.mjs --prereg experiments/voxt-validation/PREREG.md --out-dir /data/home/yale/voxt-validation-data/out` → PASS; sections=9, hashes=5, matrix=36, revisionOutput=absent.
- 36 configurations = 3 ASR models × 3 ASR contexts × 4 revision modes; oracle marked not deployable; native Voxt/macOS/MLX boundary explicit.
- Production paths zero diff; no audio/weights added.