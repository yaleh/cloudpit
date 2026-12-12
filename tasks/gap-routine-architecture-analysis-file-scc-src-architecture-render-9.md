---
id: gap-routine-architecture-analysis-file-scc-src-architecture-render-9
title: "architecture-analysis: 9 files of src/modules/architecture/render form a
  file-level SCC (ArchitecturePanel.tsx:48 → architecturePanelShell.tsx:24 →
  ArchitecturePanel.tsx); the fron"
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
9 files of src/modules/architecture/render form a file-level SCC (ArchitecturePanel.tsx:48 → architecturePanelShell.tsx:24 → ArchitecturePanel.tsx); the frontend's file-level pin (frontend-import-cycle-budget.test.ts:380-396) scans src/shared only, so no gate reads it — 753 src files / 2329 resolved file edges, 4 non-trivial file SCCs, 0 of them pinned.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1794995539540` · ts `2026-11-18T09:52:19.540Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`ArchitecturePanel`、`ArchitecturePanelShell`、`createArchitecturePanelModel`
- 涉及文件：
- `src/modules/architecture/render/ArchitecturePanel.tsx:48`
- `src/modules/architecture/render/architecturePanelShell.tsx:24`
- `src/modules/architecture/render/architecturePanelCanvas.tsx:1`
- kind：`cycle`
- verdict：`confirmed`

## Requested action
Move the panel model type into a leaf `architecturePanelModel.ts` (as src/shared/api did for the voiceConfig barrel) and widen the frontend file-level pin from src/shared to all of src/.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-18T09:52:19.540Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `file-scc-src-architecture-render-9`（routine `architecture-analysis`，runId `architecture-analysis-1794995539540`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence

**复核（立案读数在真实树上逐字复现）。** 用 AC-394 同一套扫描器的文件级版本 `scanFileImportGraph`（`server/shared/import-graph.ts`）扫 `src/`：修复前 `files=753 fileEdges=2329 nonTrivialSccs=4`，与 finding 完全一致——
- 9 文件分量：`modules/architecture/render/{ArchitecturePanel.tsx, architecturePanelShell.tsx, architecturePanelCanvas.tsx, architecturePanelFilters.tsx, architecturePanelGroups.tsx, architecturePanelMobileChrome.tsx, architecturePanelReadout.tsx, architecturePanelReadyView.tsx, architecturePanelToolbar.tsx}`；
- 14 文件分量：cockpit 页树（cockpit/index + cards/CockpitCardList + workspace 六个 + project-workspace 六个）；
- 3 文件分量：chat-voice/voice-realtime 的 captionOrdering / placeCaptions / useVoiceRealtimeSession；
- 2 文件分量：architecture/layout/engine 的 readableZoom / svgViewport。

**根因（一条类型回边，不是 9 条业务耦合）。** 该 9 文件量里指向 `ArchitecturePanel.tsx` 的回边**全部是类型导入**：6 个 fragment + readyView 的 `import type { ArchitecturePanelScope }`、shell 的 `import type { ArchitecturePanelModel }`；而 `ArchitecturePanel.tsx → architecturePanelShell.tsx` 是值导入。即 owner 文件把自己的模型类型导出给视图、视图再回头 import owner —— 与 finding 给出的最短环 `ArchitecturePanel.tsx:48 → architecturePanelShell.tsx:24 → ArchitecturePanel.tsx` 一致。

**处置（本组修掉，⛔ 不是 pin 住）。**
- 新增叶子 `src/modules/architecture/render/architecturePanelModel.ts`：`ArchitecturePanelProps`、`ArchitecturePanelRenderer`、四个分支 arm（no-session / loading / error / ready）、`ArchitecturePanelScope` 与 `ArchitecturePanelModel` union。**全为类型、无运行值**；只 import 叶子模块（dom/*、layout/*、hooks/useProjectSearch、curation 与 viewport 控制器、`@/shared/types`、react、i18next），不 import 任何 render/ 面板文件。
- shell + 7 个 fragment 改从叶子取类型（8 处 import 换源）；`ArchitecturePanel.tsx` 只留 owner hook 与 7 行组件，删掉本地两份类型定义及只服务它们的 4 个 import。
- 契约是**显式声明**而非 `ReturnType<typeof useArchitecturePanelModel>` 推导：`tsc --noEmit -p tsconfig.json` 在 `model=` 交接口做结构校验，hook 改字段而叶子不改即红。

**加宽 pin（finding 的后半句「0 of them pinned」）。** 本分支最初把 `server/shared/tests/frontend-import-cycle-budget.test.ts` 的 FILE 读法由 `src/shared` 扩到整个 `src/`（equality 读法 + `FILE_SCC_GROUPS` + JSON `fileSccGroups`，逐成员钉住剩余分量、非空转下限提到 600 文件 / 1800 边，并新增「pinned 组新增成员必须红」控制）。**该重复读法已在合并 develop 时退役**：develop 已由 sibling 任务先落地同一处棘轮（见下节「合并处置」），最终交付的是 develop 的单一 containment 读法加本任务的组下调。

**处置后读数（同一扫描器、同一口径）。** 合并 develop 后的交付树：`(file-tree) src files=869 edges=2652 sccs=[3,2]` —— architecture/render 分量为 0；剩下 3 文件组（chat-voice realtime trio）与 2 文件组（architecture layout engine pair）。

**其余分量的处置（AC 第二句要求的「可核」）。**
- 原 14 文件 cockpit/project-workspace 分量在 develop 后续的重构中已不再构成文件级环（cockpit cards 改从 `@/shared/context/OptimisticSessionContext` 读注册缝，module SCC 已空）；该环的模块级 pin 与 develop 的 containment 文件 pin 均在管。
- chat-voice/voice-realtime 3 文件、architecture/layout/engine 2 文件：现由 develop 的全 `src/` containment pin 逐组读出——新文件加入或新环出现即 red；只 pin 不拆，理由同上。

**实跑记录（全部在本 worktree，merge develop 后复跑）。**
- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/frontend-import-cycle-budget.test.ts` → tests 15 / pass 15 / fail 0，含 `(file-tree) src files=869 edges=2652`，实测 SCC 仅 `[3,2]`。
- `bash scripts/with-memory-cap.sh npx vitest run src/modules/architecture/tests` → Test Files 44 passed / Tests 691 passed（含 architectureTab 129、canvasLayoutContract、dockInspector、standalonePage、textPanel、exportMenu 等面板行为）。
- `bash scripts/with-memory-cap.sh npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` → 6/6 绿（ArchitecturePanel.tsx 行数下降只出「可下调基线」提示；新叶子约 420 行，未触 800 行上限、无模块级可变状态、无 hook 状态）。
- `node_modules/.bin/tsc --noEmit -p tsconfig.json` → exit 0；`node_modules/.bin/tsc --noEmit -p server/tsconfig.json` → exit 0。
- `node_modules/.bin/oxlint src/modules/architecture/render/` → 新叶子 0 warning；ArchitecturePanel.tsx 仅剩既有 warning。
- 预合并：`git merge --no-edit develop` 解 1 处冲突（baseline JSON 语义合并；测试文件取 develop 的单一读法并下调 closure 组，见下节）。

## ADR-007

- L_D: src-file-sccs=2 file-scc-members=5 max-file-scc-files=3 file-edges=2636 src-files=869（合并 develop 后同一扫描器实测；分组 3/2，architecture/render 分量 9→0）
- 该轴仍暗,理由:本任务只收敛 src/ 的文件级依赖图并把文件级棘轮加宽到全 src，不产生 goal 判据的达成/未达成读数

## Touches
- `src/modules/architecture/render/ArchitecturePanel.tsx`
- `src/modules/architecture/render/architecturePanelModel.ts`
- `src/modules/architecture/render/architecturePanelShell.tsx`
- `src/modules/architecture/render/architecturePanelReadyView.tsx`
- `src/modules/architecture/render/architecturePanelCanvas.tsx`
- `src/modules/architecture/render/architecturePanelFilters.tsx`
- `src/modules/architecture/render/architecturePanelGroups.tsx`
- `src/modules/architecture/render/architecturePanelMobileChrome.tsx`
- `src/modules/architecture/render/architecturePanelReadout.tsx`
- `src/modules/architecture/render/architecturePanelToolbar.tsx`
- `server/shared/tests/frontend-import-cycle-budget.test.ts`
- `server/shared/tests/frontend-import-cycle-budget.baseline.json`
- `tasks/gap-routine-architecture-analysis-file-scc-src-architecture-render-9.md`

## Blocker

**2026-11-18T10:34:41.255Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/utils/tests/voiceLiveSegmenter.test.ts: AssertionError [ERR_ASSERTION]: the long-corpus sample is missing at /data/home/yale/work/tc-verify/corpus/long/L4-nonstop.wav — the criterion cannot run without it [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=src/modules/chat/utils/tests/voiceLiveSegmenter.test.ts]
- run_id：wk-prod-anchor
- session_id：ba188ebe-f427-448c-a6a7-91639cfefb04

**2026-11-18T10:46Z — 第二轮复核：两个红都在 develop 侧且本任务不可解，park needs-human**

- 本轮实跑（worktree 已再 merge develop 至 `75ff8f5cd`，工作树干净）：
  - `npx vitest run src/modules/chat/utils/tests/voiceLiveSegmenter.test.ts` → **5 failed / 24 passed**，5 条全是同一类「不可评估」红：`the long-corpus sample is missing at /data/home/yale/work/tc-verify/corpus/long/L4-nonstop.wav`、`.../L3-sparse.wav`、`.../manifest.json`、`the LibriSpeech corpus is missing at .../corpus/public/LibriSpeech/dev-clean`。整个仓库外工作台 `/data/home/yale/work/tc-verify` 在本机已不存在（`ls` ENOENT；`find /data /home /tmp -name L4-nonstop.wav` 无结果，无同名备份/归档）。
  - `npx tsx --test server/modules/providers/tests/provider-models.service.test.ts` → 1 failed：`the predefined Codex catalog equals the packaged CLI account catalog`。线上账号目录已前进（visible 10 项，新增 `gpt-6.2-astra`、`gpt-6.2-sol`），`CODEX_PREDEFINED_MODELS` 仍 8 项。
  - 两个失败文件对本任务树都是逐字节 develop 版本：`git diff --stat develop -- <file>` 为空；delta 与本任务无关（driver 自己的一跳判定也是 UNRELATED）。
- `baseline A/B: changed-assertion` 是**签名解析工件，不是行为差异**：全量 suite 日志里 `__PERFILE__` 标记行与末尾的 `not ok -` 汇总行相隔数百行 ⇒ driver 的 8 行窗口取到空签名；基线单文件复跑日志里 `not ok` 紧邻标记行 ⇒ 取到非空签名。`provider-models` 的 `not ok` 文案不含 `AssertionError`，两侧都取空 ⇒ 恰好判过；`voiceLiveSegmenter` 的文案含 `AssertionError` ⇒ 一侧空一侧非空 ⇒ 判 changed。对照 `.quay/fan-in-suite-…~1794997732167-eedf22.log`（任务侧）与 `.quay/fan-in-suite-…~baseline-1794998020801-b0864d.log`（基线侧）可逐字复现；develop 的 `reds[].lastSignature` 与任务侧也一致。
- 为什么 park 而不是再退一轮：这两个红都不在本任务 `## Touches`，修它们会撞 anti-drift；语料是仓库外真人语音（e2e 注释原文「real human speech outside the repo」），无法在仓库内重建；`provider-models` 目录红即便修掉，`voiceLiveSegmenter` 仍会因上面的空签名工件判 hard-red ⇒ 恢复语料前本任务机械不可落地。纯 exit 只会被同样的签名无限重派（跨任务 fileRecurrence 会跳过重试上限）。
- 恢复落地所需的最小外部条件：把 `/data/home/yale/work/tc-verify`（至少 `corpus/long/{L1-dense,L2-mixed,L3-sparse,L4-nonstop,manifest.json}` 与 `corpus/public/LibriSpeech/dev-clean`）恢复到本机，或在租约环境里用 `VAD_LONG` / `VAD_CORPUS` 指向一份等价语料。恢复后 fan-in 可直接落地：`provider-models` 红与 develop 基线逐字相同 ⇒ baseline-exempt，本任务的 delta 判据本来就是绿的。
- 实现未回退：AC 2/2、DoD 2/2 仍勾；`anti-drift-touches-check` 复跑 OK（12 个实际文件全部落在 13 条声明内），`task_check` 报 `acTotal=2 acChecked=2 dodTotal=2 dodChecked=2`。

## 解阻复核（2026-12-12）

- 旧停派真因已消失：`voiceLiveSegmenter.test.ts` 的缺料红来自仓库外语料 `/data/home/yale/work/tc-verify`（当时整目录不存在）；现该目录已恢复（`corpus/long/L4-nonstop.wav`、`manifest.json` 均在，manifest sha256 `5c1fc562…`），最近全量 suite round 2312–2316 连续 `green / complete`（最新一轮 1031 pass / 0 fail / complete）。

- finding 仍成立：当前 develop 上 `ArchitecturePanel.tsx:48` → `architecturePanelShell.tsx`，`architecturePanelShell.tsx:24` → `ArchitecturePanel.tsx`（value + type 回边）。
- 分支 `task/gap-routine-architecture-analysis-file-scc-src-architecture-render-9`：**8 ahead / 2730 behind**；12 文件；`git merge-tree HEAD develop` 报 **1 处冲突**。
- 重发裁决：人类授权 `needs-human → todo`；worker 合并 develop 解冲突，按分支既有「修掉」处置（`architecture/render` 分量归 0 的读数）复跑 `frontend-import-cycle-budget` 后走 fan-in。

## 合并处置（2026-12-12）

- **develop 已先落地同一处棘轮**：sibling 任务（finding `file-scc-pin-scope-covers-2-of-14-directories`，develop 2026-11-20）已把文件级 pin 从 `src/shared` 扩到全 `src/`，用「containment（只许缩）」读法并把 9 文件 architecture/render 组写进 `FILE_SCC_BASELINE`；本分支独立加的 equality 读法（`FILE_SCC_GROUPS` + JSON `fileSccGroups`）与它重复。解冲突时**保留 develop 的单一实现、退役本分支的重复读法**：两份读法共存会让 auto-merge 后的测试文件出现两个 `assertFileSccBudget` 声明，模块直接加载失败（本轮实测的 merge 破态）。
- **本分支的「修掉」处置保留**：`architecturePanelModel.ts` 叶子仍在，`ArchitecturePanel.tsx` 不再导出模型类型；合并树实测 `(file-tree) src files=869 edges=2652 sccs=[3,2]`，architecture/render 组为 0。
- **baseline 组被下调而非留在 containment 里**：把 9 文件组从 `FILE_SCC_BASELINE` 删除。containment 下「缩进旧组」会 green，但那等于给同一环的复发留了免红通道；删除后复发即红（并把 shrinkage 控制改为取剩余组的严格子集）。
- **baseline JSON**：取 develop 的形状（`cycleGroups=[]`、`moduleSccGroups=[]`、无 `fileSccGroups`），note 取并集（develop 全文 + 本任务 2026-11-18 RE-READ + 本次 2026-12-12 RE-READ），readings 在合并树重测（files 869 / staticFileEdges 2636 / dynamicFileEdges 16 / nodeCount 164 / unresolvedInternal 102 / nonLiteralDynamic 2）。
- **复跑**：`frontend-import-cycle-budget` 15/15；`src/modules/architecture/tests` 44 files / 691 tests；`architecture-ratchet` 6/6；`tsc --noEmit`（client + server）均 exit 0；`anti-drift-touches-check` OK（12 文件全在 13 条声明内）。
