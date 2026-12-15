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
- `git diff --stat develop...HEAD`（合并最新 develop `e9ee9965f` 后）：10 files changed, 19 insertions(+), 19 deletions(-)；纯路径重定向，无行为改动。分支早前那笔 lineBudget RECORDED CHANGE（313994→313998）在合并 develop 后成为冗余——develop 侧已是严格超集（`llm-protocols.ts 363→367` 与 `task-history-generation.model.ts` 新条目 278，`totalLines=314319`），因此按语义取 develop 的基线文件，最终分支相对 develop **没有**基线差异。
- 复核命令与读数见下 `## 验证记录`。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-settings-hooks-flat-22`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
（以下读数均为合并最新 develop `e9ee9965f` 之后在 worktree 内重跑）
- hooks 根直接 `.ts` 文件：17（`ls src/modules/settings/hooks/*.ts | wc -l`），`hooks/inference/` 内 5 个文件。
- 子目录回指 hooks 根：0（`grep` 扫描 `hooks/inference/*.ts` 的 `@/modules/settings/hooks/(?!inference)` import，无命中）。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts`：15/15 pass；目录 SCC = 0、模块 SCC = 0；全树 file SCC 仅剩既有已 pin 的 `architecture/layout/engine` 2 文件组（无新增）。该判据的前提是「不新增非平凡环」，settings 子树读数为 0。
- `npm run typecheck`（client + server + scripts）：exit 0。
- `npx vitest run src/modules/settings/tests`：31 files / 146 tests pass。
- `npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts`：13/13 pass。基线状态：早在 develop 的 `6b67ebfec` 曾给 `llm-protocols.ts` 加 4 行守卫而未重录（pin 313994 / measured 313998），本分支曾按 RECORDED CHANGE 程序记 `313998`；随后 develop 自己已重录为严格超集（含 `task-history-generation.model.ts` 278 行新条目，`totalLines=314319`），合并时按语义取 develop 版本，两个判据精确相等、无回归。
- godPackages 基线中无 `settings` 前缀条目，该维度不受影响。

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
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22.md`

## Blocker

**2026-12-15T21:16:00.452Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
- run_id：wk-prod-anchor
- session_id：8f48d730-29f1-41f2-9271-e44c73784f10
- 处置：主检出已恢复 clean（那些改动由对应任务自行落地）；本续做轮已重新合并 develop、重跑全部判据后退出。

## Needs-Human

**执行 2026-12-15T21:16:01.697Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=ff: fan-in-ff-merge: working tree not clean in /data/home/yale/work/claudecodeui — the merge-mode ff must run on a clean checkout (found uncommitted changes):
fan-in-ff-merge:    M server/modules/quay/task-history-generation.model.ts
fan-in-ff-merge:    M server/modules/quay/tests/task-history-generation.test.ts
- run_id：wk-prod-anchor
- session_id：8f48d730-29f1-41f2-9271-e44c73784f10
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22-wk-prod-anchor.log
