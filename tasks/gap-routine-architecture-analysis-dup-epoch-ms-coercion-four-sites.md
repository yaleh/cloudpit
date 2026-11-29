---
id: gap-routine-architecture-analysis-dup-epoch-ms-coercion-four-sites
title: "architecture-analysis: archguard groups 433ec647 (server, 51 tokens) and
  1db0a5ee (src, 49 tokens): one concept - ISO string -> epoch ms or null -
  implemented four times in two nul"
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
archguard groups 433ec647 (server, 51 tokens) and 1db0a5ee (src, 49 tokens): one concept - ISO string -> epoch ms or null - implemented four times in two null-guard shapes, and the two src copies are byte-identical inside one module

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795693758156` · ts `2026-11-26T11:49:18.156Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`toEpochMs`、`timestampEpochMs`
- 涉及文件：
- `server/modules/observation/producers/project-truth.ts:232`
- `server/modules/quay/session-mentions.service.ts:305`
- `src/modules/quay/QuayPanel.tsx:187`
- `src/modules/quay/timelineMapping.ts:27`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
One shared coercion per tree (server/shared/utils and src/shared/utils), delete the four local copies; AC: all four sites import it and the existing timestamp-format criteria stay green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-26T11:49:18.156Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-epoch-ms-coercion-four-sites`（routine `architecture-analysis`，runId `architecture-analysis-1795693758156`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence

### 复核：不是陈旧快照，也不是 holder 已 done 后的复发

基线 develop `787d53b7d` 上四处仍各有一份本地强转（`grep -rn 'function toEpochMs\|function timestampEpochMs' server src`）：

- `server/modules/observation/producers/project-truth.ts:232`
- `server/modules/quay/session-mentions.service.ts:305`
- `src/modules/quay/QuayPanel.tsx:187`
- `src/modules/quay/timelineMapping.ts:27`

且 `QuayPanel.tsx` 与 `timelineMapping.ts` 的复制体逐字节相同（`!value` 守卫 + `Number.isNaN`），server 两份为另一种写法（`value === null` 守卫 + `Number.isFinite`）。finding 描述与基线树一致 ⇒ 真重复，按真实修复处置。

### 处置：每树一个共享强转，四处本地定义删除

- 新增 `server/shared/utils/epoch.ts`（纯函数 `epochMsFromIso(value: string | null | undefined)`），并从 `server/shared/utils/index.ts` 导出。
- 前端把 `epochMsFromIso` 加进既有 `src/shared/utils.ts` 的 TIMESTAMP FORMATTING 段（同一模块已承载 `formatRelativeTime` / `formatAbsoluteTime`）。
- 四个调用方全部改为 import 共享函数：server `project-truth.ts`（import 行 + `lastGateAt`）、`session-mentions.service.ts`（import 行 + `compareTaskReadings` 两处）；前端 `QuayPanel.tsx`（import 行 + `elapsedSince` 两处 + 缓存年龄一处）、`timelineMapping.ts`（import 行 + `resolveTimelineWindow` / `testsTimelineRanges`）。
- 读数：`grep -rn 'function toEpochMs\|function timestampEpochMs' <上述四文件>` → 0 命中；`grep -rn 'epochMsFromIso' server src` → 每树恰一个定义 + 四个文件的 import/调用点。
- 语义不变：`Date.parse` 对缺失、空串与不可解析值同样给 `NaN`，该写法与原先两种守卫在全部 `string | null` 输入上输出一致。

### 判据实跑

- 共享函数读数测试（新增于既有同形测试文件）：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/shared-utils-helpers.test.ts server/modules/observation/tests/project-truth.test.ts server/modules/quay/tests/session-mentions.test.ts` → `tests 44 / pass 44 / fail 0`（含 `epochMsFromIso names an instant, and answers null for absent or unparseable values` 与 session-mentions 的 `AC4 — task order is lastMentionAt descending, ties by id; a task with no instant sorts last`）。
- 前端：`npx vitest run src/shared/tests/sharedUtilsHelpers.test.ts src/modules/quay/tests/SessionPulse.test.tsx` → `Test Files 2 passed`、`Tests 40 passed`。
- 结构闸：`architecture-ratchet.test.ts` 6/6 pass；`server-import-cycle-budget.test.ts` 与 `frontend-import-cycle-budget.test.ts` 全绿（每个 additive 共享叶不新增环）。
- lint：`npx oxlint <改动文件>` 无 error（仅 QuayPanel 既有的 react warning）。
- typecheck：`npx tsc --noEmit -p tsconfig.json` 与 `-p server/tsconfig.json` 只报 develop 既有的两条 `shared/asr/list/sensevoice-core/index.ts TS2307 (@falcon/sensevoice/node-production)`（`124914255` 引入，owner 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 修复中，不在本任务 Touches）；本任务改动文件无类型错误。

### DoD2：探针只立案不执行

finding 由 `routine-file-gate.ts` 的 quality/dedup/rate 三道闸机械立案；修复由派发链的 worker 会话（本会话）执行，未改探针、未让例程代跑产出者。

该轴仍暗,理由:本任务只把四处本地 ISO 转 epoch-ms 强转收敛为每树一个共享纯函数并补单元测试,未运行 archguard 全量分析,没有本轮可记的量化读数

## Touches
- `server/modules/observation/producers/project-truth.ts`
- `server/modules/quay/session-mentions.service.ts`
- `src/modules/quay/QuayPanel.tsx`
- `src/modules/quay/timelineMapping.ts`
- `server/shared/utils/epoch.ts`
- `server/shared/utils/index.ts`
- `src/shared/utils.ts`
- `server/shared/tests/shared-utils-helpers.test.ts`
- `src/shared/tests/sharedUtilsHelpers.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-epoch-ms-coercion-four-sites.md`
