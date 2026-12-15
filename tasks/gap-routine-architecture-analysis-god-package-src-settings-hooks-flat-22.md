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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-src-settings-hooks-flat-22`（routine `architecture-analysis`，runId `architecture-analysis-1797351818981`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/settings/hooks/useSettingsController.ts`
- `src/modules/settings/hooks/useInferenceSettings.ts`
- `src/modules/settings/hooks/inferenceSettingsController.ts`
- `src/modules/settings/hooks/useVoiceConfig.ts`
- `tasks/gap-routine-architecture-analysis-god-package-src-settings-hooks-flat-22.md`