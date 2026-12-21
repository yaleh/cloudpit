---
id: gap-voice-validation-production-boundary-committed-vs-working-tree
title: AC-531 判据回红：生产/媒体边界读共享检出的工作树，并发会话未提交 package.json 改动即误伤；改为已提交面为闸、未提交面具名披露
status: ready
labels:
  - gap
  - voice
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-531
---
## Proposal

**判据现在为什么是假（2026-12-21 本轮直接实测，不是 ledger 尾巴）**

```
$ node experiments/voice-model-validation/check-goal.mjs \
    --prereg experiments/voice-model-validation/PREREG.md \
    --report experiments/voice-model-validation/REPORT.md
...
check-goal: ok REPORT carries per-sample/aggregate metrics and the CPU non-production disclaimer
check-goal: FAIL production paths changed:
package.json
EXIT=1
```

**机制（共享检出的未提交 WIP，不是 GOAL-066 的改动）**

- `experiments/voice-model-validation/check-goal.mjs:192` 断言 `git diff --name-only develop -- server src shared package.json` 为空。`git diff develop` 比较的是 develop 的**提交树**与**当前工作树**，因此共享检出里任何并发会话的未提交改动都会让 AC-531 变红。
- 本轮脏项是外来的：` M package.json`（新增 `"check:tree": "node scripts/tree-hygiene-check.mjs"`，mtime `2026-12-21 22:02:57 +0800`）与未跟踪的 `scripts/tree-hygiene-check.mjs`（mtime `22:03:58 +0800`）；没有任务文件声明这组 WIP（`grep -rl "tree-hygiene|check:tree" tasks/` 无命中）。
- 同一时刻 `HEAD == develop == 218ef75e4`，`git diff --name-only develop HEAD -- server src shared package.json` 为空 —— 即**提交面**相对 develop 零 diff，GOAL-066 的提交没有碰生产路径。
- 同一失败类也存在于媒体断言（`check-goal.mjs:199` 的 `git diff develop -- '*.wav' …`）：未提交/未跟踪的媒体文件同样会被读成“本 goal 新增”。

<!-- dedup-ref -->
去重/关系：AC-531 的七个声明者（六个 carrier `gap-voice-validation-corpus-prereg` / `-lfm3` / `-qwen3-asr` / `-moss` / `-scoring` / `-go-no-go`，以及 `gap-voice-validation-scores-artifact-path-decouple-from-voxt`）状态均为 done；按 regressed-criterion 规则，done 不是重复，而是上一轮修复没有覆盖本判据面的证据。上一次红（15 vs 36 臂）来自 scores 产物与 AC-541 共用路径，修复把 scores 移到 `out/goal-066/scores.json` 并加了身份 fail-closed，但没有处理同一判据里**另一个共享可变底物**：生产/媒体边界直接读共享检出的工作树。于是任何并发会话的未提交 WIP 都能在 GOAL-066 未变的情况下把 AC-531 再打红。sibling `gap-voxt-*`（AC-541，done）不涉及本文件面。

**做法**

边界读数改为“已提交面为闸 + 未提交面具名披露”：

- 已提交面（真闸）：`git diff --name-only develop HEAD -- <paths>` 必须为空；非空以具名原因失败。
- 未提交面（披露）：`git diff --name-only HEAD -- <paths>` ∪ `git ls-files --others --exclude-standard -- <paths>` 逐条列出，作为 ok 行的具名披露，不失败 —— 未提交改动不属于仓库状态，也不归本 goal 所有。
- 媒体权重用同一 helper，按 `*.wav`/`*.mp3`/`*.gguf`/`*.safetensors`/`*.bin` 路径集读数。

## Plan

1. 新增 `experiments/voice-model-validation/production-boundary.mjs`（只用 node 内置）：
   - `PRODUCTION_PATHS = ['server', 'src', 'shared', 'package.json']`、`MEDIA_PATHSPECS = ['*.wav', '*.mp3', '*.gguf', '*.safetensors', '*.bin']`。
   - `classifyBoundary({ committed, uncommitted, label })` 纯函数：committed 非空 ⇒ 抛 `Error`，消息具名（如 `production paths changed on committed history: package.json`）；uncommitted 只生成披露串，无列表时返回 `null`。
   - `readBoundary({ cwd, baseRef = 'develop', pathspecs, label })`：committed = `git diff --name-only <baseRef> HEAD -- …`；uncommitted = `git diff --name-only HEAD -- …` ∪ `git ls-files --others --exclude-standard -- …`；git 失败以具名错误上抛（fail-closed，不静默）。
2. `check-goal.mjs:192-201`：两处裸 `git diff develop --` 换成 `readBoundary` + `classifyBoundary`；成功时输出 `ok production paths have no committed diff against develop` 与 `ok no audio or model weights added on committed history relative to develop`，未提交项以 `; uncommitted changes outside this goal: <paths>` 具名披露。其余断言一条不删、不放宽（15/15 臂、N=48、PREREG 早于输出、阈值未动、六任务依赖边等保持）。
3. 新增 `experiments/voice-model-validation/tests/production-boundary.test.mjs`，只用 `mkdtempSync` 临时 git 仓库（`git init -b main`、合成提交、`-c user.name/email`），不读真实音频或外部产物：
   - 干净仓库：两个列表都空；
   - 已提交的 `package.json` 改动 ⇒ 具名抛错且消息含 `package.json`；
   - 未提交（tracked）`package.json` 改动 ⇒ 只进 uncommitted，不抛错，披露含 `package.json`；
   - 未跟踪 `server/…` 文件 ⇒ 只进 uncommitted；
   - 已提交 `*.wav` ⇒ 具名抛错；未跟踪 `*.wav` ⇒ 仅披露；
   - `experiments/foo.mjs` 之类非边界路径脏 ⇒ 两个列表都不含它。
4. `README.md` 记录边界读数：已提交面是闸，未提交面是披露，并注明原因（共享检出可被并发会话弄脏）。
5. 不碰 `server/`、`src/`、`shared/`、`package.json` 与 `experiments/voxt-validation/**`。

## AC

- [x] 判据恢复：`node experiments/voice-model-validation/check-goal.mjs --prereg experiments/voice-model-validation/PREREG.md --report experiments/voice-model-validation/REPORT.md` exit 0；stdout 含 `check-goal: PASS`、`ok production paths have no committed diff against develop`、`ok no audio or model weights added on committed history relative to develop`；运行时若共享检出存在未提交生产路径改动（本轮为 ` M package.json`），该 ok 行以 `uncommitted changes outside this goal: package.json` 具名披露且不再 FAIL。
- [x] 提交面闸不减弱（负臂）：临时 git 仓库中已提交的 `package.json` 改动使 `classifyBoundary` 抛出具名错误（消息含 `package.json`），以非零退出；已提交的 `*.wav` 同样具名失败。
- [x] 未提交外来改动不误伤（正臂）：临时仓库中未提交/未跟踪的生产路径与媒体文件只进入披露，`classifyBoundary` 不抛错；非边界路径（如 `experiments/foo.mjs`）既不进 committed 也不进 uncommitted。
- [x] `node --test experiments/voice-model-validation/tests/manifest.test.mjs experiments/voice-model-validation/tests/score.test.mjs experiments/voice-model-validation/tests/production-boundary.test.mjs` exit 0。
- [x] `git diff --name-only develop HEAD -- server src shared package.json` 为空；`git diff --name-only develop HEAD -- '*.wav' '*.mp3' '*.gguf' '*.safetensors' '*.bin'` 为空；`grep -F 'readBoundary' experiments/voice-model-validation/check-goal.mjs` 命中；`grep -F "'develop', '--'" experiments/voice-model-validation/check-goal.mjs` 无命中（工作树比较已移除）。
- [x] 六个 carrier 任务仍为 done 且依赖边不变（criterion 内既有断言随 exit 0 覆盖）；`git diff --name-only develop -- experiments/voxt-validation` 为空。

## Evidence

- 实现提交：`7009e9cc4`（task 分支），并 merge `develop`（`d0c4f30f5`，含并发会话提交的 tree-hygiene `package.json` 改动）。
- AC-531 判据（worktree，已合并 develop）：`node experiments/voice-model-validation/check-goal.mjs --prereg … --report …` exit 0，stdout 含 `check-goal: PASS`、`ok production paths have no committed diff against develop`、`ok no audio or model weights added on committed history relative to develop`。
- 未提交披露实测：在 worktree 临时留下 ` M package.json` 与未跟踪 `server/__boundary_probe__.mjs`，判据仍 exit 0 并打印 `ok production paths have no committed diff against develop; uncommitted changes outside this goal: package.json, server/__boundary_probe__.mjs`；随后 `git checkout -- package.json` 并删除探针，工作树恢复干净（`git status --short` 空）。共享检出本轮已被并发会话把 tree-hygiene 改动提交进 develop，故未提交面用临时探针复现。
- 合成仓库单测：`node --test experiments/voice-model-validation/tests/manifest.test.mjs experiments/voice-model-validation/tests/score.test.mjs experiments/voice-model-validation/tests/production-boundary.test.mjs` → 37/37 pass（含负臂：已提交 `package.json`/`*.wav` 抛具名错误；正臂：未提交/未跟踪只披露；缺 base ref fail-closed）。
- 边界读数：`git diff --name-only develop HEAD -- server src shared package.json` 空；`git diff --name-only develop HEAD -- '*.wav' '*.mp3' '*.gguf' '*.safetensors' '*.bin'` 空；`grep -F 'readBoundary' check-goal.mjs` 命中；`grep -F "'develop', '--'" check-goal.mjs` 无命中。
- `git diff --name-only develop -- experiments/voxt-validation` 空。

## DoD

在共享检出存在并发会话未提交生产路径改动（本轮为 `package.json` 的 `check:tree` 脚本）时，AC-531 判据命令真实 exit 0 并打印 `check-goal: PASS`，该路径以具名披露出现而非 FAIL；已提交面仍是真闸——任何已提交的生产路径改动或媒体权重相对 develop 出现时以具名原因失败；两个方向都由合成 git 仓库测试覆盖；生产路径、音频与模型权重零改动；上一失败类（判据读取共享可变外部底物）在 scores 产物与生产/媒体边界两处均已闭合。

## Why the earlier fix did not hold

earlier fix = `gap-voice-validation-scores-artifact-path-decouple-from-voxt`（done）。它解决的是 scores 产物被 AC-541 覆盖（15 vs 36 臂），把 AC-531 的 scores 移到 `<DATA_ROOT>/out/goal-066/scores.json` 并加身份 fail-closed。但它没有覆盖同一判据里另一个共享可变底物：生产/媒体边界直接 `git diff develop --` 读共享检出的**工作树**。只要并发会话在共享检出留下未提交的生产路径改动（本轮 `package.json` 的 `check:tree` + 未跟踪 `scripts/tree-hygiene-check.mjs`），AC-531 就会在 GOAL-066 没有任何改动的情况下再次为假。因此本次不是再清理一次工作树，而是把判据从“工作树 vs develop”改成“已提交树 vs develop 为闸、未提交项具名披露”。

## Touches

- tasks/gap-voice-validation-production-boundary-committed-vs-working-tree.md
- experiments/voice-model-validation/production-boundary.mjs (new)
- experiments/voice-model-validation/check-goal.mjs
- experiments/voice-model-validation/tests/production-boundary.test.mjs (new)
- experiments/voice-model-validation/README.md

## ADR-007 dark axis

该轴仍暗，理由：本任务只改 `experiments/voice-model-validation` 的只读判据与测试，不触碰 `server/`、`src/`、`shared/` 的模块依赖面，L_D/L_G 无可测架构读数。
