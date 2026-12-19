---
id: gap-voice-validation-scores-artifact-path-decouple-from-voxt
title: GOAL-066/AC-531 判据回归：15 臂 scores 产物被 sibling AC-541 覆盖，改为 goal-066 独占路径并补
  fail-closed 身份校验
status: ready
labels:
  - gap
  - voice
  - defect
parent: null
children: []
extra:
  schema: proposal
goal_ac: AC-531
---
## Proposal

**判据现在为什么是假（2026-12-19 本轮直接实测，不是 ledger 尾巴）**

```
$ node experiments/voice-model-validation/check-goal.mjs \
    --prereg experiments/voice-model-validation/PREREG.md \
    --report experiments/voice-model-validation/REPORT.md
…
check-goal: FAIL expected 15 scored arms, got 36     # exit 1
```

`experiments/voice-model-validation/check-goal.mjs:67` 把 AC-531 的打分产物读成 `<dataRoot>/out/scores.json`。该文件现在的 mtime 是 `2026-12-18T13:53:06+08:00`、sha256 `652729f9cad4ce521e9784f70ef600242ca83d283d960a263c4acfde51f62859`，内容是 **AC-541（Voxt 验证）** 的形状：`counts.configs=36`、`rows=1728`、thresholds 为 `cerDeltaMax / identifierDeltaMin / harmfulRateDeltaMax / intentF1Min / contentRecallMin / …`，而不是 PREREG §4 的 `cerWerAbsolute / identifierAbsolute / echoRateMax / semanticAbsolute / expectedSamples`。AC-541 的 `experiments/voxt-validation/score.mjs:21` 默认也写同一个 `out/scores.json`；其 commit `081d7969b`（2026-12-18 13:54:51 +0800，*land 36x48 CPU report and adjudication*）与这次覆盖同轮。

**为什么早先的修复没撑住**

AC-531 的 achieved（2026-12-17T18:32:17Z）是拿同一个共享文件里的 15 臂产物读出来的。当时读数确实为真，但判据读取的底物是 **AC-541 也会写**的可变外部文件：只要 sibling 再跑一轮打分，AC-531 就自己变红——本轮正是如此。因此“把 15 臂 scores 再写回 `out/scores.json`”只能绿到 AC-541 的下一轮，不是修复。判据需要**路径所有权 + 外来产物的 fail-closed 身份校验**，而不是再覆盖一次。

**现有真实产物没有丢**

- `out-final/` 的 8 个终态 JSONL 仍在（720 行 = 15 臂 × 48，mtime 2026-12-18 02:26），覆盖全部 5 个模型变体 × PREREG 3 档。
- 用当前仓库的 `score.mjs` 对 `out-final` 复跑：`arms=15 evaluated=15 partial=0 not-evaluated=0 missing=0`。
- 由它重新生成的 `REPORT.md` 与仓库已提交版在数值/表格上逐字节一致（仅 `生成时间：` 行不同）；`ADJUDICATION.md` 仅 `Generated from` / `Scores:` 路径行不同。也就是说已提交的 15 臂读数仍可复算，坏掉的只是共享路径上的 scores 产物。

**做法**

1. 新增 `experiments/voice-model-validation/artifact.mjs` 作为唯一真源：
   - `DATA_ROOT`（env `VOICE_VALIDATION_DATA_ROOT`，默认 `/data/home/yale/voice-validation-data`）；
   - `SCORES_ARTIFACT = <DATA_ROOT>/out/goal-066/scores.json`（AC-531 独占；AC-541 继续拥有 `out/scores.json`，本任务不改它）；
   - `assertAc531Scores(scores)`：断言 `schemaVersion` 属 AC-531 的 shape、`corpusId === 'voice-corpus-0c2e455b90e9b149'`、thresholds 五个键与 PREREG §4 冻结值逐一相等、`arms` 是对象；否则抛 `not AC-531 scores artifact: …`（消息里带实际 corpus / 实际出现的 threshold 键）。只做身份/形状断言，不重算分数。
2. `check-goal.mjs`：新增 `--scores`（默认 `SCORES_ARTIFACT`）；读取顺序改为 读文件 → `assertAc531Scores` → 既有 15/evaluated/N=48 断言。任何外来产物（包括本轮 `out/scores.json`）必须在第一条以**具名原因**失败，不再冒名成 `expected 15 scored arms, got 36`。GOAL-066 退出条件 1–6 的既有断言一条都不删、不放宽。
3. `report.mjs` / `adjudicate.mjs` / `score.mjs`：`--scores` / `--out` 的默认值与 repro 渲染统一走 `SCORES_ARTIFACT`；`report.mjs#renderRepro` 不再假设 `scores.inputs.dir/scores.json`（这正是当前 §6 复跑命令指错/指旧的根因）。
4. 用新路径重生成：`score.mjs --inputs out-final … --out <DATA_ROOT>/out/goal-066/scores.json`（目录 0700、文件 0600），再重生成 `REPORT.md` 与 `ADJUDICATION.md`；两处 §6 复跑命令必须指向 goal-066 路径，README 的目录说明同步。
5. `tests/score.test.mjs` 增加合成 fixture 用例（不读真实音频、不读外部产物）：默认路径解析；AC-541 的 36 臂/`cerDeltaMax` 形状被具名拒绝；15 臂 AC-531 形状通过；拒绝发生在臂数断言之前。
6. 不碰 `experiments/voxt-validation/**` 与 `out/scores.json`。若 AC-541 也需要 namespace，另立任务，不在本卡夹带。

<!-- dedup-ref -->
去重/关系：AC-531 的六个 carrier（`gap-voice-validation-corpus-prereg`、`-lfm3`、`-qwen3-asr`、`-moss`、`-scoring`、`-go-no-go`）均为 done，但它们的完成只证明当时的 15 臂读数；本轮判据为假的原因在共享外部产物路径，这六个任务没有、也不应拥有该路径的所有权。sibling `gap-voxt-*`（goal_ac AC-541，均 done）是同一外部 data root 的另一目标，`gap-voxt-scoring-report` 默认写 `out/scores.json`；本任务只把 AC-531 移开，不修改 AC-541 的树或文件。

## AC

- [x] `node experiments/voice-model-validation/check-goal.mjs --prereg experiments/voice-model-validation/PREREG.md --report experiments/voice-model-validation/REPORT.md` exit 0；stdout 含 `ok 15/15 arms evaluated with N=48`，且 GOAL-066 退出条件 1–6 的既有 ok 行全部仍在（PREREG 早于输出 / manifest 48 个 hash 复算 / 8 个 JSONL 覆盖与字段 / 六任务 done 与依赖边 / 门槛未动 / REPORT 指标与 CPU 非生产声明 / 生产路径零 diff / 未新增音频与权重）。执行时 AC-541 的 `out/scores.json` 原样存在、且不属于本任务的读取面。
- [x] 专属产物存在且形状正确：`/data/home/yale/voice-validation-data/out/goal-066/scores.json`；`node -e` 断言 `Object.values(s.arms).length===15`、每臂 `status==='evaluated'` 且 `aggregate.n===48`、`counts.partial===0 && counts.notEvaluated===0 && counts.missing===0`、`thresholds` 等于 `{cerWerAbsolute:0.02, identifierAbsolute:-0.05, echoRateMax:0.02, semanticAbsolute:-0.05, expectedSamples:48}`、`corpusId==='voice-corpus-0c2e455b90e9b149'`，exit 0；`stat -c '%a'` 目录为 `700`、文件为 `600`（data root 本身仍 700）。
- [x] 负臂（外来产物 fail-closed）：`node … check-goal.mjs --scores <非 goal-066 的 scores JSON> --prereg … --report …` exit 1，stderr 含具名 `not AC-531 scores artifact`（或等价明确文案）并指出实际 corpus/threshold，且**不是** `expected 15 scored arms, got 36`。至少用今日的 `/data/home/yale/voice-validation-data/out/scores.json` 跑一次；该文件若已被 AC-541 重写/删除，则用测试 fixture 的同 schema 副本复制到临时路径执行。
- [x] 复算确定性：同一 `out-final` 输入复跑 `score.mjs` 两次到两个临时路径，删除 `generatedAt` 后两份 JSON 相等（`cmp` exit 0）；从专属产物重生成 `report.mjs` 与 `adjudicate.mjs` 到临时路径后，与已提交的 `REPORT.md` / `ADJUDICATION.md` 在仅归一化 `生成时间：` 行（REPORT）后 `diff` 为空。
- [x] `node --test experiments/voice-model-validation/tests/score.test.mjs` exit 0，包含上述 artifact 解析/外来形状拒绝/合法形状通过/拒绝先于臂数断言的新用例；测试不读真实音频或外部 scores。
- [x] `git diff --name-only develop -- server src shared package.json` 为空；`git diff --name-only develop -- '*.wav' '*.mp3' '*.gguf' '*.safetensors' '*.bin'` 为空。
- [x] `grep -R "out/scores.json" experiments/voice-model-validation` 无匹配；`grep -R "out/goal-066/scores.json" experiments/voice-model-validation` 命中 check-goal / artifact / REPORT / ADJUDICATION；`git diff --name-only develop -- experiments/voxt-validation` 为空。

## DoD

AC-531 的 criterion 命令在共享检出上真实 exit 0；15 臂 × 48 的 scores 产物落在 `<DATA_ROOT>/out/goal-066/scores.json`（0600/0700）、全部 evaluated，阈值与 PREREG §4 冻结值一致；`REPORT.md` 与 `ADJUDICATION.md` 由该产物重生成并随分支提交，§6 复跑命令指向 goal-066 路径且从该产物可逐字节复现（仅时间戳行不同）；用真实 AC-541 产物作 `--scores` 时判据以具名外来产物原因 fail-closed，而不是再报 15/36；生产路径零 diff、git 不含音频/权重；`experiments/voxt-validation/**` 与 `out/scores.json` 未被本任务改动。

## Touches

- tasks/gap-voice-validation-scores-artifact-path-decouple-from-voxt.md
- experiments/voice-model-validation/artifact.mjs (new)
- experiments/voice-model-validation/check-goal.mjs
- experiments/voice-model-validation/score.mjs
- experiments/voice-model-validation/report.mjs
- experiments/voice-model-validation/adjudicate.mjs
- experiments/voice-model-validation/tests/score.test.mjs
- experiments/voice-model-validation/REPORT.md
- experiments/voice-model-validation/ADJUDICATION.md
- experiments/voice-model-validation/README.md

## ADR-007 dark axis

该轴仍暗,理由:本任务只移动 experiments/voice-model-validation 的 scores 产物路径并加身份校验，未触及被测代码的架构轴与 L_D/L_G 测量面。