---
id: gap-routine-architecture-analysis-cycle-providers-dsh-settings-dsh-services
title: "architecture-analysis: Fresh archguard package-granularity reading
  (scope bcc56acf, generated 2026-12-11) finds exactly one directory SCC: 3
  packages / 4 edges — dsh-settings/dsh-s"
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
Fresh archguard package-granularity reading (scope bcc56acf, generated 2026-12-11) finds exactly one directory SCC: 3 packages / 4 edges — dsh-settings/dsh-settings-module.ts:4 imports ../services/sessions-watcher.service.js, list/dsh/provider.ts:37 imports ../../dsh-settings/dsh-settings-service.js, and services/session-synchronizer.service.ts:153 and :195 dynamically import @/modules/providers/list/dsh/sessions.js; deleting any one edge drops maxScc 3→1.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796944839929` · ts `2026-12-10T23:20:39.929Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`createDshSettingsModule`、`registerDshOwnerSessionRoot`、`createDshSettingsSource`、`synchronizeDshOwnerSessions`、`DshSessionSynchronizer`
- 涉及文件：
- `server/modules/providers/dsh-settings/dsh-settings-module.ts:4`
- `server/modules/providers/list/dsh/provider.ts:37`
- `server/modules/providers/services/session-synchronizer.service.ts:153`
- `server/modules/providers/services/session-synchronizer.service.ts:195`
- kind：`dependency-cycle`
- verdict：`confirmed`

## Requested action
Break the loop at the dynamic-import leg: extract a provider-agnostic session-synchronizer port under server/shared/ports that the dsh provider registers, so services no longer imports list/dsh/sessions.js; alternatively inject registerDshOwnerSessionRoot into the dsh settings module instead of importing services. Re-run the package-cycle reading to confirm maxScc=1.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-10T23:20:39.929Z

## Disposition

**复核（finding 复现）**：本任务 worktree 基线是 `develop`（`0a29e0c88`）。在**已提交树**上，finding 的三条边都不存在：

- `server/modules/providers/dsh-settings/` 不存在：`git ls-files server/modules/providers/dsh-settings/` = 0，worktree 无该目录。
- `session-synchronizer.service.ts` 没有 `@/modules/providers/list/dsh/sessions.js` 动态导入（该位置是 `synchronizeProviderFile` 的 `provider: LLMProvider` 参数）；`list/dsh/provider.ts` 没有 `../../dsh-settings/dsh-settings-service.js` 边，只有同目录 `list/dsh/sessions.js` 的普通静态导入。
- 观测符号 `createDshSettingsModule` / `registerDshOwnerSessionRoot` / `createDshSettingsSource` / `synchronizeDshOwnerSessions` 在**任何分支 ref** 上都不存在（`git grep` 全 refs 命中 0）。

finding 的 file:line 逐字存在于主检出（`/data/home/yale/work/claudecodeui`，分支 `author`）的**未提交工作树**：

- `?? server/modules/providers/dsh-settings/`（untracked）：`dsh-settings-module.ts:4` 正是 `import { registerDshOwnerSessionRoot } from '../services/sessions-watcher.service.js'`；
- `M server/modules/providers/list/dsh/provider.ts:37`：新增 `import { createDshSettingsSource, ... } from '../../dsh-settings/dsh-settings-service.js'`；
- `M server/modules/providers/services/session-synchronizer.service.ts:153` 与 `:195`：新增 `await import('@/modules/providers/list/dsh/sessions.js')`。

**处置：已有机制在管、失败在哪一步** —— ⛔ 不以「已注意到」结案：

- **已有机制在管**：这套 owner-scoped DSH 设置/session-root 实现正在主检出工作树里由另一条开发线**未提交地**编写（文件 mtime 00:22–07:10，findings ts 对应本地 07:20），其落地接缝（`server/index.ts` 注入）正是 finding requested action 的方向；站立的 AC-394 目录/文件级环棘轮（`server/shared/tests/server-import-cycle-budget.test.ts`：目录级 `sccs=[]` + committed file-SCC baseline）会在该实现**提交**到 develop 时把任何新增目录 SCC 读红。修法属于该实现的作者：本任务不能改未提交的主检出 WIP，也不应把该 WIP 复制进独立任务分支。
- **失败在哪一步**：architecture-analysis 探针的**输入作用域选择**——它读取的是主检出的工作树（含 untracked/未提交改动），而不是某个已提交 ref；finding 的 file:line 与该 WIP 逐字吻合，但在 `develop`（`0a29e0c88`）及全部分支上不可复现。故本任务没有可提交的环边可断；一旦该 WIP 提交，同一探针/棘轮会重新给出针对提交树的读数。

**实跑证据（本任务 worktree，develop 基线 `0a29e0c88`）**
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → `tests 14 / pass 14 / fail 0`；目录级读数 `files=792 staticEdges=3211 dynamicEdges=4 sccs=[]`（0 个非平凡目录 SCC），`[ac394] nodes=124 unresolvedInternal=17 nonLiteralDynamic=2`；文件级读数 `[8,4,3,2,2]`，全部落在 committed `SERVER_FILE_SCC_BASELINE` 内。
- 上文 `git ls-files` / `git grep`（全 refs）/ `git status --porcelain`（`??`/`M`）读数均可在主检出与 worktree 复跑。

- L_G server-import-cycle-budget: cycles=0 files=792 staticEdges=3211 dynamicEdges=4

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `cycle-providers-dsh-settings-dsh-services`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/dsh-settings/dsh-settings-module.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `tasks/gap-routine-architecture-analysis-cycle-providers-dsh-settings-dsh-services.md`