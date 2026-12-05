---
id: gap-routine-architecture-analysis-architecture-viewport-high-fanout
title: "architecture-analysis: modules/architecture/render/viewport is 18 files
  / 45 entities emitting 338 outbound cross-package relations with 0 inbound; 25
  import statements reach layou"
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
modules/architecture/render/viewport is 18 files / 45 entities emitting 338 outbound cross-package relations with 0 inbound; 25 import statements reach layout/drawing and 18 reach layout/engine.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796471597855` · ts `2026-12-05T11:53:17.855Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`PlantUmlGraph`、`usePlantUmlDrawing`、`useCanvasDrawingSemantics`
- 涉及文件：
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx:195`
- `src/modules/architecture/render/viewport/usePlantUmlDrawing.ts:120`
- `src/modules/architecture/render/viewport/useCanvasDrawingSemantics.ts:59`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Extract PlantUmlGraph.tsx's 1,820-line canvas/pointer/semantic logic into the existing viewport hooks and consolidate layout access behind one viewport-local adapter; AC: PlantUmlGraph.tsx < 600 lines, direct import statements into layout/drawing and layout/engine each <= 10, no new directory SCC.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-05T11:53:17.855Z

## 处置（Disposition）— 复核成立；requested action 无法合法关闭 finding，按结构性残余记录（2026-12-05）

### 复核读数（同一 instrument；worktree @ `586fa4435`）

`node /data/home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze -s src --lang typescript -f json --work-dir /tmp/ag-viewport-high-fanout --no-cache --concurrency 8` → scope `574ed428`；包读数用与 MCP `archguard_detect_god_packages` 同一实现的 `computePackageFanMetricsFromRelations`（`archguard/dist/analysis/package-metrics-analysis.js`）从 `query/574ed428/arch.json` 计算：

- `modules/architecture/render/viewport`：fileCount **18**（17 个含实体文件 + `index.ts`）、entityCount **45**、fanOut **338**、fanIn **0** —— 与 finding 四个数字逐项一致，finding 仍然成立。
- 出边（338）目标分解：**layout/drawing 115**、**layout/engine 64**、hooks 18、dom/interaction 16、dom 15、dom/planning 11、shared 11、layout/plantuml 10；其余为个位数。其中 **73 条**的目标 `extractPackageName` 不含目录（裸符号 / 字面量 / 扁平名：`HTMLElement` 8、`MinimapViewportReading` 7、`Element` 6、`React.JSX` 5、`MinimapRect`/`MinimapScroll` 各 4、`"collapsed"`/`"full"` 字面量、各视图类型名等），并非真实包边；真实目录出边为 265。
- 关系类型：**call 101 / dependency 237**。
- 直接 import 语句（含 `import type`）：layout/drawing **25**、layout/engine **18**（与 finding 同值）。
- 环：`query --arch-dir /tmp/ag-viewport-high-fanout --scope 574ed428 --cycles` → `No dependency cycles detected.`；加 `--output-scope package` → `No directory-level dependency cycles detected.`

### 关键复核发现（suggestedAction 的每一项都已过时、不可达，或只是改指标）

1. **「Extract PlantUmlGraph.tsx's canvas/pointer/semantic logic into the existing viewport hooks」已经在树上完成。** 该 1,820 行文件今天只剩 props / JSX / chrome 组合：canvas、pointer、keyboard、fit/zoom、semantic 逻辑分别由 `usePlantUmlDrawing`、`useCanvasPointerInteractions`、`useCanvasKeyboardNavigation`、`useCanvasFitZoom`、`useCanvasDrawingSemantics`、`useCanvasSurfaceBindings` 承担 —— 这些正是 `300c0adc7 refactor(architecture): split render/ god-package into viewport, inspector and curation leaves` 抽出的 hook，也正是本任务 Touches 列出的文件。当前文件行构成：注释 536 行、空行 69 行、代码 1,216 行，其中 `return (...)` JSX 块 510 行。**该建议描述的抽取不是待办，而是既成事实。**
2. **`PlantUmlGraph.tsx < 600` 与探针自己的 `tooManyFiles` / `tooManyEntities` 阈值互相冲突。** 要再移出约 1,220 行，只能新增组件文件；包内 fileCount 18，archguard god-package 默认 `minFiles=20` ⇒ **最多只能加 1 个文件（19）**，加第 2 个即 fileCount 20，探针会新增 `tooManyFiles` reason。entityCount 45、`minEntities=50`，同样只剩 5 个实体余量（抽出 5 个导出函数即 50）。把新文件放进子包只是把同一批边改记到子包（仓库既有结论 `god-package-split-lowers-size-not-relation-fanout`），总耦合不变。
3. **「direct import statements … each <= 10」只能靠同包 re-export 适配器刷数字，且不降 fanOut。** archguard 的 fanOut 计的是实体间 `call`（101）/`dependency`（237）关系；`export { x } from` 只改写 dependency 边，call 仍解析到原包实体（同族 `claude-provider-high-fanout` 复核的最小夹具实测：同包 port 10→4，子包 port 10→10）。同包适配器能把 import 语句数压到 ≤10，却不会让 finding 的 338 下降；子包适配器还会新增目录并可能改变目录 SCC。这与 `mcp-gateway-high-fanout` 处置中拒绝的「改指标，不是修问题」同类，⛔ 不采用。
4. **finding 不可能靠任何代码改动消失。** 本包在 archguard god-package 分类里的唯一 reason 是 `highFanOut`（fanIn 0 < minFanIn 5、18 < minFiles 20、45 < minEntities 50）。阈值固定 `minFanOut=20`；一个 render 消费包必然要调用 layout/drawing 与 layout/engine，fanOut 结构上不可能 <20。即使按 suggestedAction 全部完成，例程下一轮仍会以同一 `highFanOut` 立案。
5. **「0 inbound」是 barrel 解析伪影，不是隔离。** 本包有 5 个非测试外部消费者：`ArchitecturePanel.tsx`、`ArchitectureRefreshDialog.tsx`、`architecturePanelReadyView.tsx`、`architecturePanelFilters.tsx`、`architecturePanelReadout.tsx`，全部经 `@/modules/architecture/render/viewport` barrel 导入；archguard 不穿透 barrel，把这些依赖记成裸目标（`PlantUmlGraph`、`useArchitectureRefresh`、`createArchitectureChromeController` 等），因此 viewport 目标包读数 fanIn=0。真实入边存在，finding 的「0 inbound」低估了真实消费方。

### 已有机制在管 / 失败在哪一步

- **在管**：`server/shared/tests/architecture-ratchet.test.ts` 的 `oversizeFiles` 把 `src/modules/architecture/render/viewport/PlantUmlGraph.tsx` 钉在 **1820** 行，只许降不许升；`server/shared/tests/frontend-import-cycle-budget.test.ts` 钉住 `src` 的目录 / 模块 / 文件 SCC（viewport 无环、无新增组）。
- **失败在**：没有一条已提交的棘轮 pin fanIn / fanOut；也没有机制把「render 消费叶包的合法外指耦合」从 god-package 分类中排除。探针只用一个固定 `minFanOut=20`，`fanIn≈0`（barrel 伪影）与层间方向性都不参与裁定 —— 例程把结构性预期（render 层调用 layout 层）当成可修缺陷。
- **处置**：不拆包、不做适配器刷指标（避免 metric gaming）；把复核读数、机制与失败点记录在此，作为结构性残余。
- **可执行的后续（不在本任务范围，需单独任务与 AC）**：(a) 给 fanOut 建 shrink-only 棘轮（baseline 338，只许降）；或 (b) 让例程对 barrel 解析导致的 `fanIn≈0`、且位于 render 消费层的包不按 god-package 立案，而记作 coupling inventory。

## 验证记录（Evidence）

- 包读数：见上文 `analyze -s src` + `computePackageFanMetricsFromRelations`（archguard 0.1.45，worktree @ `586fa4435`）→ fileCount=18 / entityCount=45 / fanIn=0 / fanOut=338；出边 call=101 / dependency=237。
- import 语句：`grep -rn "from '@/modules/architecture/layout/drawing" src/modules/architecture/render/viewport/` = **25** 行；`.../layout/engine` = **18** 行。
- 环读数：`query --scope 574ed428 --cycles` → 无实体环；`--output-scope package` → 无目录环。
- 已有机制实跑：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → **6/6 pass**（五维均不升；PlantUmlGraph.tsx 1820 为已提交 pin）；`... --test server/shared/tests/frontend-import-cycle-budget.test.ts` → **15/15 pass**（viewport 无 SCC / 无新增组）。
- 载体核对：`.quay/routine-findings.jsonl` 第 385 行 finding `architecture-viewport-high-fanout`（runId `architecture-analysis-1796471597855`，verdict `confirmed`），rationale 与本轮读数逐项一致。
- 探针只立案不执行：复核、archguard 读数、棘轮实跑全部由派发链 worker 会话执行，例程未代跑。

## ADR-007 dark-axis record
- L_G archguard: entityCycles=0 directoryCycles=0 scope=src

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `architecture-viewport-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796471597855`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `src/modules/architecture/render/viewport/PlantUmlGraph.tsx`
- `src/modules/architecture/render/viewport/usePlantUmlDrawing.ts`
- `src/modules/architecture/render/viewport/useCanvasDrawingSemantics.ts`
- `docs/proposals/architecture-viewport-high-fanout-disposition.md` (new)
- `tasks/gap-routine-architecture-analysis-architecture-viewport-high-fanout.md`