---
id: gap-voxt-context-probe-declared-shape
title: AC-541 判据回红：外部 context-probe 产物被 8 样本重跑改成 24 行，check-goal 硬钉 12
  行；改为声明形状+身份 fail-closed 校验并补齐同文原因
status: ready
labels:
  - gap
  - voxt
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-541
---
## Proposal

**判据现在为什么是假（2026-12-20 本轮直接实测，不是 ledger 尾巴）**

```
$ node experiments/voxt-validation/check-goal.mjs \
    --prereg experiments/voxt-validation/PREREG.md \
    --report experiments/voxt-validation/REPORT.md
check-goal: ok PREREG, REPORT, ADJUDICATION, scores, revision JSONL, context probe and run metadata exist
check-goal: ok 36 configurations x 48 samples present with revision/prompt/arm/latency/RSS fields
check-goal: ok PREREG freeze predates all new revision/context outputs
check-goal: ok PREREG thresholds are unchanged
check-goal: ok REPORT/ADJUDICATION carry native/portable boundary, oracle, post-stop and all three models
check-goal: ok run metadata marks batch-only, no streaming, loopback-only revision server
check-goal: FAIL expected 12 context-probe rows, got 24      # exit 1
```

**机制（不是症状）**

- `experiments/voxt-validation/check-goal.mjs:117` 把 context probe 的行数钉死为 `4 * 3`，`:122` 只遍历 `manifest.samples.slice(0, 4)`。
- 同一 harness 的 `experiments/voxt-validation/context-probe.mjs:26` 是参数化 `--limit`（默认 4）；其 carrier `gap-voxt-portable-harness` 明确写「选 4-8 个样本」。
- 仓库外产物 `/data/home/yale/voice-validation-data/out/context-probe.jsonl` 在 `2026-12-18T06:08:49.611Z`（14:08:49 +0800）被一次 8 样本运行改写成 24 行，`context-probe.report.json` 同步为 `samples=8, rows=24, rowsWithContext=16`。该运行随 commit `57f25c107`（2026-12-18 14:12:21 +0800，*record reproducible run metadata and context checks*）落地。
- AC-541 在 `2026-12-18T05:55:16Z` 已置 achieved，上述 8 样本重跑发生在它之后；直到 driver 的 `2026-12-19T20:09:03Z` 回合才重跑判据并记录 fail。
- 因此“早先的修复”没有撑住：五个 `gap-voxt-*` carrier 证明的是实现与当时的 12 行读数，判据面却把一个 magic row count 钉在一个共享、可参数化重跑的外部产物上。把产物重跑回 4 样本只能绿到下一次合法的 4-8 样本运行——与 `gap-voice-validation-scores-artifact-path-decouple-from-voxt` 同一失败类（判据读取 sibling 可改写的共享外部产物），但本任务处理 AC-541 自己的 probe 声明形状/身份，不复用其文件。

**当前 8 样本产物本身也不完整**

- 8 个样本的 hotword 放置全部成立：no-context 不含任一 project/oracle 热词；project-index 含全部 64 个 project 热词；oracle 含全部 26 个 oracle 热词（本轮用 `loadContexts` 重算）。
- 6/8 样本三档输出互不相同（distinct `3,3,3,2,3,2`），但 `a20395a9-0f97-4d0c-ac2a-be534350c67f` 与 `c944ec1f-9c35-4ce0-91a7-b4ae90ca9838` 三档输出完全相同，`context-probe.report.json` 的 `distinct[]` 没有记录原因。`gap-voxt-portable-harness` 的 AC 要求「若模型输出完全相同，记录原因，不伪造」，当前产物没有满足。

**本轮读数**

- `/data/home/yale/voice-validation-data/out/context-probe.jsonl`：24 行 = 8 样本 × 3 档；字段 `sampleId,tier,arm,promptVersion,systemText,text,language,latencyMs,peakRssKb,error,status`；24/24 `status=ok`。
- `context-probe.report.json`：`samples=8, tiers=[no-context,project-index-hotwords,oracle-hotwords], rows=24, rowsWithContext=16, checkedAt=2026-12-18T06:08:49.611Z, promptVersion=qwen3-asr-validation/v1, nativeVoxt=false, portableAnalogue=true`。
- 修复所需的模型与 runtime 均在：`/data/home/yale/models/voice-validation/qwen3-asr-1.7b`（4.4G）、`/data/home/yale/voice-validation-runtime/venv/bin/python`。

<!-- dedup-ref -->
去重/粒度：本轮在飞且声明 `goal_ac: AC-541` 的任务为 0（`task_list` search `voxt` / `AC-541` 全部 `done` 或 `superseded`；`task-granularity-advice.js` 对下面 Touches 返回 `peers: []`、`mentions: []`）。sibling `gap-voice-validation-scores-artifact-path-decouple-from-voxt`（done）是同一失败类（判据读取 sibling 可改写的共享外部产物），但它只把 AC-531 的 scores 移到 `<DATA_ROOT>/out/goal-066/` 并改 `experiments/voice-model-validation/**`；本任务改 AC-541 的 probe 声明形状与身份校验，文件不重叠。`gap-voxt-platform-audit` / `-prereg-corpus` / `-portable-harness` / `-cpu-run` / `-scoring-report` 均 done，按 2a 不构成重复：它们证明的是实现落地，本轮判据为假说明其判据面没有覆盖「外部产物被合法重跑改写形状」。

## Plan

1. 新增 `experiments/voxt-validation/lib/probe-check.mjs`，导出纯函数 `assertContextProbe({ probeRows, report, manifest, contexts, promptVersion })`；所有失败抛出具名原因（带实际值），check-goal 与测试共用：
   - **report 形状/身份**：`samples` 为整数且 `4 <= samples <= Math.min(8, manifest.samples.length)`；`tiers` 逐项等于 `['no-context','project-index-hotwords','oracle-hotwords']`；`rows === samples * tiers.length`；`promptVersion === promptVersion`（当前 `qwen3-asr-validation/v1`）；`model === 'qwen3-asr-1.7b'`；`nativeVoxt === false`；`portableAnalogue === true`。
   - **JSONL 形状/身份**：行数 `=== report.rows`；`(sampleId, tier)` 集合恰等于 report 声明的样本 × 3 档（无重复、无多余、无缺失）；声明的 sampleId 全部属于 48 样本 manifest；每行 `promptVersion === promptVersion`；`status ∈ {ok, no-speech, not-evaluated}`；`ok`/`no-speech` 行有非空 `text`，`not-evaluated` 行有 `error`。
   - **逐样本实质判据**（对**所有声明样本**，不只是前 4 个）：恰 3 档；no-context 不含任一 project 与 oracle 热词；project-index 含全部 project 热词；oracle 含全部 oracle 热词；`report.distinct` 对每个声明样本恰一条，且 `distinctOutputs >= 2` 或 `reason` 为 ≥20 字符的非空字符串。
   - 失败文案必须点名实际值（如 `context probe report declares 3 samples (allowed 4..8)`、`context probe JSONL row set != report declared 8 samples x 3 tiers`、`probe <id> has identical tiers and no recorded reason`），不得再出现 `expected 12`。
2. `check-goal.mjs`：把 `out/context-probe.report.json` 加入必需文件列表；删除 `:117` 的 `4 * 3` 与 `:122` 的 `slice(0, 4)`；加载 report/contexts 后调用 `assertContextProbe`，成功输出 `ok context probe declares <samples> samples x 3 tiers, <rows> rows`。其余六条断言一条不删、不放宽。
3. `context-probe.mjs`：`distinct[]` 增加 `identical` 与 `reason`——仅当三档文本完全相同时写入由实际输出派生的原因（如 `all three tiers returned identical text '<前 40 字符>'; no context-driven difference observed`），不相同则 `reason: null`；保持写盘前 `rows === samples * tiers.length` 的 fail-closed 检查，不一致时非零退出；绝不伪造差异。
4. 用真实 CPU runtime 重生成仓库外产物（不是手改 JSON）：`node experiments/voxt-validation/context-probe.mjs --limit 8 --data-root /data/home/yale/voice-validation-data`；若前台超过单次 Bash 上限，用 `systemd-run --user --unit=voxt-context-probe-final --wait --collect ...` 运行并记录 unit 结果。记录新的 `checkedAt`、rows、逐样本 distinct/reason。
5. 新增 `experiments/voxt-validation/tests/probe-check.test.mjs`（合成 fixture，不读音频/外部文件）：4 样本 12 行通过；8 样本 24 行通过；同文样本带 reason 通过；同文无 reason 被点名拒绝；JSONL/report 计数不符被点名拒绝；`samples=3` 被 4..8 边界拒绝；`promptVersion` 不符被点名拒绝；声明样本不在 48 样本 manifest 中被拒绝；hotword 放置的 4 个违规 fixture（no-context 含 project、no-context 含 oracle、project 缺热词、oracle 缺热词）各被点名拒绝。
6. 更新 `STATUS.md` 的 `(12 rows)` 为声明形状（当前 `24 rows = 8 samples x 3 tiers`），写明同文样本必须有记录原因；`README.md` 说明 probe 样本数由 report 声明（4-8）并被校验，不是常量。
7. 不碰 `experiments/voice-model-validation/**` 与生产路径。

## AC

- [ ] AC1 判据恢复：`node experiments/voxt-validation/check-goal.mjs --prereg experiments/voxt-validation/PREREG.md --report experiments/voxt-validation/REPORT.md` exit 0；stdout 含 `check-goal: PASS` 与 `ok context probe declares <n> samples x 3 tiers, <n*3> rows`（`4 <= n <= 8`）；stdout 无 `expected 12`；其余既有 `ok` 行（PREREG 与产物存在 / 36x48 字段 / PREREG 早于输出 / 阈值未动 / REPORT+ADJUDICATION 词汇 / run metadata / 五任务与顺序边 / 生产零 diff 与无媒体）全部仍在。
- [ ] AC2 纯函数正负控：`node --test experiments/voxt-validation/tests/probe-check.test.mjs` exit 0，覆盖 Plan 第 5 步全部用例；每个拒绝用例断言具名文案（含样本 id / 实际计数 / 期望与实际 promptVersion），且断言不含 `expected 12`。
- [ ] AC3 外部产物自洽：`node -e` 读 `/data/home/yale/voice-validation-data/out/context-probe.jsonl` 与 `.report.json`，断言 `report.rows === report.samples * 3`、`report.samples ∈ [4,8]`、`promptVersion === 'qwen3-asr-validation/v1'`、`nativeVoxt === false && portableAnalogue === true`、JSONL 行数 `=== report.rows` 且 `(sampleId,tier)` 集合等于声明集合、每个声明样本 `distinctOutputs >= 2 || reason.length >= 20`、`report.checkedAt` 晚于 `git log -1 --format=%cI -- experiments/voxt-validation/context-probe.mjs` 的提交时刻、probe 文件 mtime 晚于 `git log -1 --format=%ct -- experiments/voxt-validation/PREREG.md` 的秒值；exit 0。
- [ ] AC4 hotword 判据不减弱：同一 `node -e` 用 `loadContexts` 对**每个声明样本**断言 no-context 不含任一 project(64) 与 oracle(26) 热词、project-index 含全部 64、oracle 含全部 26；exit 0；且 AC2 测试含 Plan 第 5 步的 4 个 hotword 违规 fixture，各自被点名拒绝。
- [ ] AC5 生产边界与整套测试：`git diff --name-only develop -- server src shared package.json` 为空；`git diff --name-only develop -- '*.wav' '*.mp3' '*.gguf' '*.safetensors' '*.bin'` 为空；`git ls-files 'experiments/voxt-validation/*.jsonl' 'experiments/voxt-validation/*.wav'` 为空；`node --test experiments/voxt-validation/tests/*.test.mjs` exit 0（整套 voxt 测试，不只新文件）。
- [ ] AC6 文档去魔法数：`grep -F '12 rows' experiments/voxt-validation/STATUS.md` 无命中；`grep -F 'declared' experiments/voxt-validation/STATUS.md` 与 `grep -F 'reason' experiments/voxt-validation/STATUS.md` 各至少命中 1 行；`grep -F '4-8' experiments/voxt-validation/README.md` 至少命中 1 行。

## DoD

判据命令在共享检出上真实 exit 0，读取的是仓库外由真实 Qwen3-ASR CPU 重跑生成的产物（不是手改 JSON）：`context-probe.jsonl`/`.report.json` 的声明样本数（4-8）× 3 档自洽，每个样本的 hotword 放置逐条成立，三档同文的样本带由实际输出派生的记录原因；校验逻辑位于纯模块并被合成正/负 fixture 覆盖，外来或被重塑的产物以具名原因 fail-closed（不再是 12/24 magic count）；AC-541 其余断言（36x48、PREREG 早于输出、阈值未动、REPORT/ADJUDICATION、五任务图与顺序边、生产零 diff、无新增音频/权重）全部保持且未被放宽；生产路径零改动，raw 数据与模型仍在仓库外。

## Why the earlier fix did not hold

earlier fix = 五个 `gap-voxt-*` carrier 与 `57f25c107` 的 run-metadata 提交，均已完成；它们没有覆盖「判据读取一个可被合法参数化重跑改写的共享外部产物」。AC 在 05:55Z 置 achieved 后，14:08Z 的 8 样本运行把产物改成 24 行，判据从此为假且无人重读。因此本次不是再把产物写回 12 行，而是把判据从「固定 12 行」改成「按 report 声明的 4-8 样本形状 + 身份校验 + 逐样本实质判据」，并把同文样本的原因纳入判据。

## Touches

- tasks/gap-voxt-context-probe-declared-shape.md
- experiments/voxt-validation/check-goal.mjs
- experiments/voxt-validation/context-probe.mjs
- experiments/voxt-validation/lib/probe-check.mjs (new)
- experiments/voxt-validation/tests/probe-check.test.mjs (new)
- experiments/voxt-validation/STATUS.md
- experiments/voxt-validation/README.md

## ADR-007 dark axis

该轴仍暗，理由：本任务只改 `experiments/voxt-validation` 的只读判据与 probe 产物自检，不触碰 `server/`、`src/`、`shared/` 的模块依赖面，L_D/L_G 无可测架构读数。
