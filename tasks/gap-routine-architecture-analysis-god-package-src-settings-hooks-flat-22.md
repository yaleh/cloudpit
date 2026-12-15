---
id: gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22
title: "architecture-analysis: Fresh scope 93e0a992 (staleness=fresh):
  modules/settings/hooks = 22 direct .ts files / 37 entities / fanIn 40 / fanOut
  188, tripping tooManyFiles(>=20)+highF"
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
Fresh scope 93e0a992 (staleness=fresh): modules/settings/hooks = 22 direct .ts files / 37 entities / fanIn 40 / fanOut 188, tripping tooManyFiles(>=20)+highFanIn+highFanOut; 3,409 LOC of flat hooks mixing inference profiles, credentials/OAuth, voice, provider catalogs, git, MCP navigation and web push, with only one internal cluster (5 inference files importing each other).

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797351818981` · ts `2026-12-15T16:23:38.981Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-src-settings-hooks-flat-22`
- 观测符号：`useSettingsController`、`createInferenceSettingsController`、`useInferenceSettings`、`useVoiceConfig`
- 涉及文件：
- `src/modules/settings/hooks/useSettingsController.ts:122`
- `src/modules/settings/hooks/useInferenceSettings.ts:1`
- `src/modules/settings/hooks/inferenceSettingsController.ts:98`
- `src/modules/settings/hooks/useVoiceConfig.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract the 5-file inference cluster (inferenceProfileApi/Draft/Model, inferenceSettingsController, useInferenceSettings) into hooks/inference/ as a leaf, leaving 17 direct files at the root; AC: hooks direct fileCount<20, no subdir imports the hooks root, frontend-import-cycle-budget reads 0 non-trivial SCCs, and typecheck passes.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-src-settings-hooks-flat-22` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-15T16:23:38.981Z

## 处置结论
已修掉（不是「已注意到」）。5 个 inference 文件（`inferenceProfileApi` / `inferenceProfileDraft` / `inferenceProfileModel` / `inferenceSettingsController` / `useInferenceSettings`）整体 `git mv` 到新叶子目录 `src/modules/settings/hooks/inference/`，hooks 根只剩 17 个直接 `.ts` 文件（< 20，finding 的 tooManyFiles 闸不再触发）；两个 tab 卡片、`InferenceSettingsTab` 与其测试的 import 同步指向新路径。

- 集群内部只 import `@/shared/*` 与同目录文件：对 `@/modules/settings/hooks/<非 inference>` 的 import 数为 0，即子目录不回指 hooks 根。
- `git diff --stat`：10 files changed, 19 insertions(+), 19 deletions(-)；纯路径重定向，无行为改动。
- 复核命令与读数见下 `## 验证记录`。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-settings-hooks-flat-22`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
- hooks 根直接 `.ts` 文件：17（`ls src/modules/settings/hooks/*.ts | wc -l`），`hooks/inference/` 内 5 个文件。
- 子目录回指 hooks 根：0（`grep` 扫描 `hooks/inference/*.ts` 的 `@/modules/settings/hooks/(?!inference)` import，无命中）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts`：15/15 pass；目录 SCC = 0、模块 SCC = 0；全树 file SCC 仅剩既有已 pin 的 `architecture/layout/engine` 2 文件组（无新增）。该判据的前提是「不新增非平凡环」，settings 子树读数为 0。
- `npm run typecheck`（client + server + scripts）：exit 0。
- `npx vitest run src/modules/settings/tests`：31 files / 146 tests pass。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts`：9/9 pass（godPackages 前十无 settings/hooks，基线无需改动）。

## ADR-007 暗轴记录
- L_G frontend-import-cycle-budget: directorySccs=0 moduleSccs=0 fileSccsOutsideBaseline=0

## Touches
- `src/modules/settings/hooks/inference/inferenceProfileApi.ts`
- `src/modules/settings/hooks/inference/inferenceProfileDraft.ts`
- `src/modules/settings/hooks/inference/inferenceProfileModel.ts`
- `src/modules/settings/hooks/inference/inferenceSettingsController.ts`
- `src/modules/settings/hooks/inference/useInferenceSettings.ts`
- `src/modules/settings/tabs/InferenceSettingsTab.tsx`
- `src/modules/settings/tabs/inference-settings/ProviderCard.tsx`
- `src/modules/settings/tabs/inference-settings/ReplySuggestionsCard.tsx`
- `src/modules/settings/tabs/inference-settings/TaskHistoryCard.tsx`
- `src/modules/settings/tests/InferenceSettingsTab.test.tsx`
- `tasks/gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22.md`

## Blocker

**2026-12-15T16:41:02.679Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M scripts/task-history-provider.mjs
fan-in-ff-merge:    M server/modules/llm-gateway/inference-settings.types.ts
fan-in-ff-merge:    M server/modules/llm-gateway/llm-protocols.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/inference-settings.test.ts
fan-in-ff-merge:    M server/modules/llm-gateway/tests/llm-client.test.ts
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
fan-in-ff-merge:    M src/modules/quay/TaskHistoryReport.tsx
fan-in-ff-merge:    M src/modules/quay/tests/taskHistoryReport.test.tsx
fan-in-ff-merge:   ?? shared/task-history/extract-json.js
- run_id：wk-prod-anchor
- session_id：3882576e-8fe9-4d91-991b-7859a246aa28

**2026-12-16T03:55:00+08:00 — worker 未落地（exited-not-landed，重试轮）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui。挡路文件全部属于**另一个活的交互会话**的未提交 WIP，与本任务无关；本 worker 的实现与判据全部为绿、worktree 干净，**无需重写**。
- 阻塞 owner：peer 名 “agy 会话 c5bc4998 的进展”，session_id `85475b06-ec5e-4a6d-89fe-c95d0d7f6842`（另一同名 peer `50540589…` 已澄清自己的改动只有 `e58c8c9a0`，与本阻塞无关）。owner 的 turn 已于 2026-12-16T03:20 结束（transcript 末条为 `tools-used`），其 WIP 在等用户决定是否提交，已两次 SendMessage 送达但未被消费。
- 本 worker 已重跑复核（2026-12-16）：hooks 根 17 个直接 `.ts`、`hooks/inference/` 5 个文件、回指 hooks 根 0；frontend-import-cycle-budget 15/15；architecture-ratchet 9/9；`npx vitest run src/modules/settings/tests` 31 files / 146 tests；`npm run typecheck` exit 0；anti-drift `ANTI-DRIFT OK`（11 files，均在 Touches）；verify-run `not-evaluated: no-scoped-command-declared`。
- 挡路的 13 个路径（2026-12-16T03:52 实测 `git status --porcelain`）：
  - ` M scripts/task-history-provider.mjs`
  - ` M server/modules/llm-gateway/inference-settings.types.ts`
  - ` M server/modules/llm-gateway/inference-types.ts`
  - ` M server/modules/llm-gateway/llm-client.ts`
  - ` M server/modules/llm-gateway/llm-protocols.ts`
  - ` M server/modules/llm-gateway/tests/inference-settings.test.ts`
  - ` M server/modules/llm-gateway/tests/llm-client.test.ts`
  - ` M server/modules/quay/task-history-generation.model.ts`
  - ` M server/modules/quay/tests/task-history-generation.test.ts`
  - ` M src/modules/quay/TaskHistoryReport.tsx`
  - ` M src/modules/quay/tests/taskHistoryReport.test.tsx`
  - `?? shared/task-history/extract-json.js`
  - `?? shared/task-history/response-shapes.js`
- 解除顺序：① owner（或经用户授权）把这 13 个路径提交到 develop，或 `git stash push -u -m "task-history WIP before fan-in ff"`；② 主检出 `git status --porcelain` 变空；③ 把本任务拉回 ready 重派 —— 只需在既有 worktree `merge develop` 后退出，**实现无需重写**。
- ⛔ 本 worker 未 stash/commit/checkout/assume-unchanged 别人的 WIP（live session 的工作不可回滚）。
- worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22`（分支已含最新 develop，head 见退出时提交）
- run_id：wk-prod-anchor
- session_id：0841b394-eb72-46f1-873c-87d7296fd1e0
