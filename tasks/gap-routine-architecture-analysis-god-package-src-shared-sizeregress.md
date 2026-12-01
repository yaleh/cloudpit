---
id: gap-routine-architecture-analysis-god-package-src-shared-sizeregress
title: "architecture-analysis: archguard 0.1.45 (scope src 93e0a992, temp
  work-dir): package shared = 15 direct files / 58 entities / fanIn 1342
  relation-edges / fanOut 35, reasons=[highFa"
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
archguard 0.1.45 (scope src 93e0a992, temp work-dir): package shared = 15 direct files / 58 entities / fanIn 1342 relation-edges / fanOut 35, reasons=[highFanIn,highFanOut,tooManyEntities] — the 2026-11-05 split left it at 48 entities, and root regrowth (modelCatalog.ts 7 entities added 2026-11-29, replySuggestionsFailure.ts 2026-11-22, replySuggestionsType.ts + diagnosticsType.ts 2026-11-18) pushed it back over the 50 threshold.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796125937547` · ts `2026-12-01T11:52:17.547Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`normalizeAssistantCatalog`、`modelRouteKey`、`cn`、`isEditableTarget`、`UserPreferences`
- 涉及文件：
- `src/shared/modelCatalog.ts:94`
- `src/shared/utils.ts:22`
- `src/shared/replySuggestionsFailure.ts:1`
- `src/shared/diagnosticsType.ts:1`
- `src/shared/types.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Convert src/shared/utils.ts (26 exports, 479 importer files) into src/shared/utils/index.ts + concern files so the @/shared/utils specifier is unchanged, and move modelCatalog.ts and replySuggestionsFailure.ts into their own subpackages; AC: evaluateGodPackages(scope=src) no longer lists shared for tooManyEntities (<=49), tsc --noEmit -p tsconfig.json exit 0, frontend-import-cycle-budget.test.ts file-SCC set unchanged, src/shared tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-01T11:52:17.547Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-src-shared-sizeregress`（routine `architecture-analysis`，runId `architecture-analysis-1796125937547`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/shared/utils.ts`
- `src/shared/utils/index.ts` (new)
- `src/shared/utils/classNames.ts` (new)
- `src/shared/utils/clipboard.ts` (new)
- `src/shared/utils/editableTarget.ts` (new)
- `src/shared/utils/notificationSound.ts` (new)
- `src/shared/utils/numbers.ts` (new)
- `src/shared/utils/platform.ts` (new)
- `src/shared/utils/providerDisplay.ts` (new)
- `src/shared/utils/records.ts` (new)
- `src/shared/utils/stores.ts` (new)
- `src/shared/modelCatalog.ts` (deleted; moved to subpackage)
- `src/shared/modelCatalog/index.ts` (new)
- `src/shared/replySuggestionsFailure.ts` (deleted; moved to subpackage)
- `src/shared/replySuggestionsFailure/index.ts` (new)
- `src/shared/diagnosticsType.ts`
- `src/shared/types.ts`
- `src/shared/api/requests.ts`
- `src/modules/chat/tests/newSessionModelProviderOption.test.tsx`
- `scripts/asr-proxy-only-ssrf-check.test.mjs`
- `.oxlintrc.json`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/frontend-import-cycle-budget.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-src-shared-sizeregress.md`

## 验证记录
- L_G archguard: cycles=0（scope src；`frontend-import-cycle-budget.test.ts` 21/21，directory cycleGroups 空、module SCC 空、file-SCC 仍为基线三组、src/shared 文件 SCC 空）
- `evaluateGodPackages(scope=src)`：`shared` entityCount 58 → 35（阈值 50，<=49 达成），fileCount 15 → 13，reasons 由 `[highFanIn,highFanOut,tooManyEntities]` → `[highFanIn]`；tooManyEntities 已消失。
- 拆分形态：9 个无 `@/shared/types` 依赖的 concern 模块移入 `src/shared/utils/`（`utils.ts` 作为 `@/shared/utils` 与 277 个 `@/shared/utils.js` 说明符的可寻址入口再导出，因为 `.js` 说明符在 Bundler 解析下不会落到目录 index）；依赖 `@/shared/types` 类型的 helper 留在 `utils.ts`，使 `shared/utils` 对 `shared` 无出边，目录环棘轮保持 0。`modelCatalog.ts` / `replySuggestionsFailure.ts` 各自移入同名子包，说明符不变。
- `npm run typecheck`（tsconfig/server/scripts 三段 `tsc --noEmit`）exit 0。
- `npx oxlint src/ server/ scripts/ shared/` exit 0（仅既有 warning）。
- `server/shared/tests/architecture-ratchet.test.ts` + `frontend-import-cycle-budget.test.ts`：21/21 pass。
- `npx vitest run src/shared/tests`：51 files / 384 tests pass；受影响的 `src/modules/{chat,plugins,quay,settings}` 测试 12 files / 127 tests pass。
- 注：`scripts/asr-proxy-only-ssrf-check.test.mjs` 的 fixture 列表已按新布局补齐，但该测试在 develop 基线（主检出）上同样红于 `Cannot find package '@/shared'`，属既有红，不由本任务引入。
