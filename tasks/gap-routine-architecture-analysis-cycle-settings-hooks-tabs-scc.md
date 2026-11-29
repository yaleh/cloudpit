---
id: gap-routine-architecture-analysis-cycle-settings-hooks-tabs-scc
title: "architecture-analysis: 2-package SCC (settings/hooks <-> settings/tabs):
  the hook imports cockpitSessionStartSettingsController from tabs while the tab
  imports the hook."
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
2-package SCC (settings/hooks <-> settings/tabs): the hook imports cockpitSessionStartSettingsController from tabs while the tab imports the hook.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795953075105` · ts `2026-11-29T11:51:15.105Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`useCockpitSessionStartSettings`、`CockpitSessionStartSettingsTab`、`cockpitSessionStartSettingsController`
- 涉及文件：
- `src/modules/settings/hooks/useCockpitSessionStartSettings.ts:12`
- `src/modules/settings/tabs/CockpitSessionStartSettingsTab.tsx:4`
- kind：`cycle`
- verdict：`confirmed`

## Requested action
Relocate cockpitSessionStartSettingsController into settings/hooks (data layer) or a leaf contract dir so settings/hooks no longer depends on settings/tabs.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-29T11:51:15.105Z

## 处置
`cockpitSessionStartSettingsController.ts` 从 `src/modules/settings/tabs/` 迁到 `src/modules/settings/hooks/`（数据层），`useCockpitSessionStartSettings.ts` 改为同包相对导入。于是 `settings/hooks` 不再有任何指向 `settings/tabs` 的边，目录级 SCC `settings/hooks ↔ settings/tabs` 消失；`tabs -> hooks` 的单向依赖保留（tab 仍调用 hook）。`src/` 的 import 图棘轮 `server/shared/tests/frontend-import-cycle-budget.test.ts` 与 baseline JSON 同批把该组从 pin 中下调（shrink-only 的合法降组）。

## 验证记录
- 实跑 `tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts`：15/15 pass；目录级 pin 由 3 组降为 2 组后 equality 仍通过，证明 `settings/hooks ↔ settings/tabs` 组已不再被测得。
- 实跑 `vitest run src/modules/settings/tests/CockpitSessionStartSettingsTab.test.tsx`：5/5 pass（迁移后的控制器经 hook 正常装载）。
- `tsc --noEmit -p tsconfig.json` 仅剩 develop 既有的 `@falcon/sensevoice/node-production` 缺失（`shared/asr/list/sensevoice-core/index.ts`，非本任务文件，由 gap-ac332 在管），本任务改动文件无类型错误。
- L_G frontend-import-cycle-budget: cycles=2 (directory-level SCCs in src after the fix; pinned baseline lowered from 3 groups to 2)

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cycle-settings-hooks-tabs-scc`（routine `architecture-analysis`，runId `architecture-analysis-1795953075105`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/settings/hooks/useCockpitSessionStartSettings.ts`
- `src/modules/settings/tabs/CockpitSessionStartSettingsTab.tsx`
- `src/modules/settings/tabs/cockpitSessionStartSettingsController.ts`
- `src/modules/settings/hooks/cockpitSessionStartSettingsController.ts`
- `server/shared/tests/frontend-import-cycle-budget.test.ts`
- `server/shared/tests/frontend-import-cycle-budget.baseline.json`
- `tasks/gap-routine-architecture-analysis-cycle-settings-hooks-tabs-scc.md`

## Blocker

**2026-11-29T13:14:24.208Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=13561 lint passed=false end_ms=1795957826733 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,lint changed=-]
- run_id：wk-prod-anchor
- session_id：bb73e2a1-7c6c-4904-bcf9-da3a634f3836
