---
id: gap-routine-architecture-analysis-transcript-utils-grab-bag
title: "architecture-analysis: modules/chat-transcript/utils/transcript is 16
  flat files / 49 entities / 2,570 lines at fanOut 77 against fanIn 3 (one
  entity below the detector floor), mix"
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
modules/chat-transcript/utils/transcript is 16 flat files / 49 entities / 2,570 lines at fanOut 77 against fanIn 3 (one entity below the detector floor), mixing message transforms, tool grouping, work-segment grouping, selection store, search locator and syntax-highlight theming in one utils directory.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796558004515` · ts `2026-12-06T11:53:24.515Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`groupWorkSegments`、`isWorkSegmentMember`、`transcriptSelectionStore`、`setTranscriptSelection`、`parseToolPayload`
- 涉及文件：
- `src/modules/chat-transcript/utils/transcript/workSegments.ts:103`
- `src/modules/chat-transcript/utils/transcript/transcriptSelectionStore.ts:25`
- `src/modules/chat-transcript/utils/transcript/messageTransforms.ts:113`
- `src/modules/chat-transcript/utils/transcript/toolGrouping.ts:12`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split the utils directory by concern into formatting/, grouping/, selection/ and search/ leaves behind barrels; AC: archguard reports each leaf <= 8 files and <= 25 entities, the transcript vitest suite is green, and no new directory SCC appears in frontend-import-cycle-budget.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-06T11:53:24.515Z

## 处置结论（Disposition）

已修掉（commit `bb591a67d`）。finding 的复核与处置：

- 复核：`.quay/routine-findings.jsonl:392` 的 `findingId: transcript-utils-grab-bag`、`runId: architecture-analysis-1796558004515`、`verdict: confirmed` 逐字存在；本任务开工前 archguard 对该目录的读数 `(root) files=16, entities=49` 与 finding 的 16 files / 49 entities 一致。
- 处置：15 个平铺文件按 concern 迁入 `formatting/`（文本投影：chatFormatting、messageTransforms、streamingMarkdown、syntaxHighlightTheme）、`grouping/`（行分组与身份：toolGrouping、workSegments、workSegmentTitle、messageKeys、liveRowIdentity）、`selection/`（选区与可寻址：transcriptSelectionStore、referenceTargets、replyItems）、`search/`（searchTargetLocator）、`geometry/`（行几何：contentHeightModel、jumpAnchorLock）五个叶子，每个叶子有自己的 `index.ts` barrel，根 `index.ts` 只做 re-export。`geometry/` 是 finding 所列六类 concern 里 row-geometry 那一类，两个文件既不属于 formatting 也不属于 grouping，单列成叶而不是塞进别的叶子。
- 无新 SCC：叶子之间没有 import 边（`workSegments → messageKeys/toolGrouping` 两条边都在 `grouping/` 内部），目录图仍是 0 个非平凡 SCC。

## Evidence

measured 2026-12-06，worktree `claudecodeui-worktrees/gap-routine-architecture-analysis-transcript-utils-grab-bag`，base `75801c043`。

archguard（primary instrument，scope 只含 `src/modules/chat-transcript/utils/transcript`，两次都是全新 `--work-dir`，`--no-cache`）：

```
# before
archguard analyze --sources src/modules/chat-transcript/utils/transcript --lang typescript --format json --work-dir /tmp/ag-before/work --output-dir /tmp/ag-before/out --no-cache
  transcript/class/all-classes: Entities: 49, Relations: 84
archguard query --arch-dir /tmp/ag-before/work --package-stats 3 --output-scope package
  (root): files=16, entities=49, methods=0

# after
archguard analyze --sources ... --work-dir /tmp/ag-after/work --output-dir /tmp/ag-after/out --no-cache
  transcript/class/all-classes: Entities: 49, Relations: 84
archguard query --arch-dir /tmp/ag-after/work --package-stats 3 --output-scope package
  grouping:   files=6, entities=14
  formatting: files=5, entities=10
  selection:  files=4, entities=12
  geometry:   files=3, entities=10
  search:     files=2, entities=3
  (root):     files=1, entities=0
archguard query --arch-dir /tmp/ag-after/work --cycles
  No dependency cycles detected.
```

每个叶子文件数 2–6（<= 8）、entities 3–14（<= 25）；根包从 16 files / 49 entities 降到 1 file / 0 entities，总 entities 仍为 49（无丢失）。

测试（vitest 只有 `src/**`；server 判据走 tsx --test）：

```
npx vitest run src/modules/chat/utils/tests/referenceTargets.test.ts src/modules/chat/utils/tests/replyItems.test.ts \
  src/modules/chat/tests/streamingMarkdownComponent.test.tsx src/modules/chat/tests/useTranscriptSelection.test.tsx \
  src/modules/chat/tests/streamingMarkdown.test.ts src/modules/chat/tests/toolGrouping.test.ts \
  src/modules/chat/tests/workSegmentGrouping.test.ts src/modules/chat/tests/chatFormatting.test.ts \
  src/modules/chat/tests/contentHeightModel.test.ts src/modules/chat/tests/jumpAnchorLock.test.ts \
  src/modules/chat/tests/searchTargetLocator.test.ts src/modules/chat/tests/syntaxHighlightTheme.test.ts \
  src/modules/chat/tests/workSegmentKeyStability.test.tsx src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx
  => 14 files / 186 tests passed

npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts \
  server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/cloudpit-runtime-flip.test.ts
  => 32 pass / 0 fail
  frontend-import-cycle-budget: directory SCCs = []（pinned 0）；whole-tree file SCCs = [9,3,2]，
  与 committed FILE_SCC_BASELINE 三组逐成员一致（无新增组/成员）。
  architecture-ratchet: 5 个维度均在基线内（`liveRowIdentity.ts` 的 moduleMutableState 键已从旧
  路径重键到 `grouping/liveRowIdentity.ts`，读数仍为 1）。

npm run typecheck
  => exit 0（client + server + scripts 三份 tsconfig）
```

路径敏感的判据已同步：`server/shared/tests/cloudpit-runtime-flip.test.ts`（replyItems.ts 源码读取）、
`e2e/session-lifecycle-scenario.spec.ts`（liveRowIdentity 的 Vite 模块 URL 与 `@/` alias）、
`src/modules/chat/utils/tests/referenceTargets.test.ts`（示例路径与 matchKeys 断言）、
`src/modules/chat/tests/streamingMarkdownComponent.test.tsx`（vi.mock 说明符）。

## 暗轴记录（ADR-007）
- L_D archguard: rootFiles=1 rootEntities=0 leaves=5 maxLeafFiles=6 maxLeafEntities=14
- L_G archguard: cycles=0 dirSccs=0 fileSccs=3

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `transcript-utils-grab-bag`（routine `architecture-analysis`，runId `architecture-analysis-1796558004515`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `e2e/session-lifecycle-scenario.spec.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `server/shared/tests/cloudpit-runtime-flip.test.ts`
- `src/modules/chat-transcript/hooks/useTranscriptSelection.ts`
- `src/modules/chat-transcript/hooks/useTranscriptSelectionText.ts`
- `src/modules/chat-transcript/index.ts`
- `src/modules/chat-transcript/utils/transcript/formatting/chatFormatting.ts` (new)
- `src/modules/chat-transcript/utils/transcript/formatting/index.ts` (new)
- `src/modules/chat-transcript/utils/transcript/formatting/messageTransforms.ts` (new)
- `src/modules/chat-transcript/utils/transcript/formatting/streamingMarkdown.ts` (new)
- `src/modules/chat-transcript/utils/transcript/formatting/syntaxHighlightTheme.ts` (new)
- `src/modules/chat-transcript/utils/transcript/geometry/contentHeightModel.ts` (new)
- `src/modules/chat-transcript/utils/transcript/geometry/index.ts` (new)
- `src/modules/chat-transcript/utils/transcript/geometry/jumpAnchorLock.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/index.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/liveRowIdentity.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/messageKeys.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/toolGrouping.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/workSegmentTitle.ts` (new)
- `src/modules/chat-transcript/utils/transcript/grouping/workSegments.ts` (new)
- `src/modules/chat-transcript/utils/transcript/index.ts`
- `src/modules/chat-transcript/utils/transcript/search/index.ts` (new)
- `src/modules/chat-transcript/utils/transcript/search/searchTargetLocator.ts` (new)
- `src/modules/chat-transcript/utils/transcript/selection/index.ts` (new)
- `src/modules/chat-transcript/utils/transcript/selection/referenceTargets.ts` (new)
- `src/modules/chat-transcript/utils/transcript/selection/replyItems.ts` (new)
- `src/modules/chat-transcript/utils/transcript/selection/transcriptSelectionStore.ts` (new)
- `src/modules/chat/tests/streamingMarkdownComponent.test.tsx`
- `src/modules/chat/utils/tests/referenceTargets.test.ts`
- `tasks/gap-routine-architecture-analysis-transcript-utils-grab-bag.md`