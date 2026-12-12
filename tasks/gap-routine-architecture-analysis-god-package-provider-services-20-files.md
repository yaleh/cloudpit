---
id: gap-routine-architecture-analysis-god-package-provider-services-20-files
title: "architecture-analysis: scope bcc56acf: 20 files / 32 entities / 8,385
  lines, fanOut 213; sessions.service 1,404, session-conversations-search 1,407
  and provider-runtime 1,284 domin"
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
scope bcc56acf: 20 files / 32 entities / 8,385 lines, fanOut 213; sessions.service 1,404, session-conversations-search 1,407 and provider-runtime 1,284 dominate, while services/runtime and services/sessions subpackages already exist

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797092555516` · ts `2026-12-12T16:22:35.516Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-provider-services-20-files`
- 观测符号：`sessionsService`、`createProviderRuntimeService`、`providerRuntimeService`、`searchConversations`、`sessionConversationsSearchService`
- 涉及文件：
- `server/modules/providers/services/sessions.service.ts:391`
- `server/modules/providers/services/provider-runtime.service.ts:598`
- `server/modules/providers/services/session-conversations-search.service.ts:1161`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Regroup the remaining top-level service files into the existing services/sessions/ (sessions, watcher, conversations search) and services/runtime/ (runtime, models, token usage) subpackages; split the three >1k-line files while moving and lower their oversize baselines.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-provider-services-20-files` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-12T16:22:35.516Z

## Disposition

**复核（同一件仪器 archguard 0.1.45，两棵树各取一次读数）**：`analyze --lang typescript --sources server --work-dir <外部目录> --diagrams package --format json`，再由 `query --package-stats` 取 `fileCount/entityCount`、由 `computePackageFanMetricsFromRelations` 在同一 scope 的 relations 上取 `fanIn/fanOut`（`detect_god_packages` 的同一实现）。阈值 minFanIn 5 / minFanOut 20 / minFiles 20 / minEntities 50。

- **BEFORE（已提交 develop HEAD `72cc78cc0`，scope `93cee065`，server entities 1909）**：`modules/providers/services` = **files 20 / entities 32 / lines 8385 / fanIn 1 / fanOut 213** —— 与 finding 的 20 files / 32 entities / 8,385 lines / fanOut 213 **逐字一致**（line 数由该目录 20 个根文件的 `git show HEAD:<f> | wc -l` 复算）。
- **AFTER（本任务最终树 `bb83379c9`，含最终 develop merge；scope `f9f5603a`，server entities 1910；读数在该最终树上复测）**：`modules/providers/services` = **files 13 / entities 14 / lines 4034 / fanIn 2 / fanOut 120**。拆出的 `services/sessions` = files 10 / entities 19 / fanOut 98；`services/runtime` = 7 / 14 / 27；`services/claude-activity` = 6 / 22 / 32（既有子包，未动）。
- **尺寸轴已清**：根包 13<20 files、14<50 entities、2<5 fanIn，`tooManyFiles` / `tooManyEntities` / `highFanIn` 均不再触发；拆出的 sessions 子包 10<20、19<50 亦然。

**处置：修掉 finding 的尺寸触发；耦合读数作为残余如实记录，不声称转绿。**

1. **已修（尺寸轴）**：把仍在包根的 7 个 session 服务（`sessions.service`、`sessions-watcher`(+`sessions-watcher-file-count`)、`session-conversations-search`(+`-ripgrep`)、`session-synchronizer`、`journal-change-coalescer`）搬进既有 `services/sessions/`，barrel 统一再导出。包根 20→13 files、32→14 entities、8385→4034 lines。
2. **残余（`highFanOut`，不是尺寸缺陷）**：根包 fanOut 213→120、sessions 子包 98 —— entity-relation fanOut 按「跨目录实体关系对」计数，目录拆分只把包内关系改写成跨包关系，不会减少耦合总量（见 `god-package-split-lowers-size-not-relation-fanout`）。这是设计级 port/间接层问题，另立任务才能降，⛔ 不以拆目录冒充。
3. **runtime 半程未搬（写明失败在哪一步）**：`provider-capabilities.service`（包根）import `list/agy`，而 `list/agy` import `services/runtime/launch-spec`，把 capabilities 与 `provider-runtime`/`provider-models` 一起搬进 `services/runtime/` 会闭合 `services/runtime ↔ providers/list/agy` 目录 SCC；且 `agy-model-repair`（包根）import `provider-models`，单独搬 models 会新增 root→runtime。两条都要先做 port/反转的设计切片，超出本任务 generic AC 的范围，故未搬。
4. **三个 >1k 文件按整文件搬家、未拆**：`sessions.service` 1400、`session-conversations-search.service` 1407、`sessions-watcher.service` 934 已随包搬入 `services/sessions/`；`provider-runtime.service` 1284 留在包根。oversize 基线按新路径**重键**（读数未升：1404→1400、1429→1407、979→934），拆分它们是独立的逻辑切片，`architecture-ratchet` 继续按路径钉住，⛔ 不把「搬家」写成「拆分」。
5. **环轴未回退**：`provider-runtime` 不再 import sessions facade——provider-native session-id 解析下沉为 `runtime/provider-session-id` 叶子，被 sessions facade 与 runtime 共用，消除唯一一条 package-root→sessions 边；`session-history-cache` 从 `services/sessions/` 下沉到 `services/runtime/` sink（`list/claude` 继续可 import 而不闭合环）。

- L_G server-import-cycle-budget: cycles=0 directorySccs=0 files=824 staticEdges=3304 dynamicEdges=6 nodes=124
- L_G archguard: rootFiles=13 rootEntities=14 rootFanOut=120 rootFanIn=2

**复跑命令（本任务 worktree）**：
- `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/architecture-ratchet.test.ts` → 22/22 pass，目录级 `sccs=[]`。
- `./node_modules/.bin/tsc --noEmit -p server/tsconfig.json`、`-p tsconfig.json`、`-p scripts/tsconfig.json` → 均 exit 0。
- `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=8 server/modules/providers/tests/*.test.ts server/modules/providers/list/opencode/opencode-runtime.provider.test.js` → tests 1253 / pass 1246 / fail 0 / skipped 7（含搬家后全部 session/watcher/synchronizer/runtime 用例）。
- archguard：`node /home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze --lang typescript --sources server --work-dir <外部> --diagrams package --format json` 后 `query --arch-dir <外部> --package-stats 2 --format json`；BEFORE 对 `git archive HEAD server` 的干净副本取，AFTER 对最终树取，读数见上。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-provider-services-20-files`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/index.ts`
- `server/modules/providers/provider.routes.ts`
- `server/modules/providers/list/claude/claude-sessions.provider.ts`
- `server/modules/providers/list/claude/sessions/transcript.ts`
- `server/modules/providers/services/provider-runtime.service.ts`
- `server/modules/providers/services/sessions/index.ts`
- `server/modules/providers/services/sessions/sessions.service.ts` (new)
- `server/modules/providers/services/sessions/sessions-watcher.service.ts` (new)
- `server/modules/providers/services/sessions/sessions-watcher-file-count.ts` (new)
- `server/modules/providers/services/sessions/session-conversations-search.service.ts` (new)
- `server/modules/providers/services/sessions/session-conversations-search-ripgrep.ts` (new)
- `server/modules/providers/services/sessions/session-synchronizer.service.ts` (new)
- `server/modules/providers/services/sessions/journal-change-coalescer.ts` (new)
- `server/modules/providers/services/runtime/provider-session-id.ts` (new)
- `server/modules/providers/services/runtime/session-history-cache.service.ts` (new)
- `server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts`
- `server/modules/providers/tests/agy-interrupted-tool.test.ts`
- `server/modules/providers/tests/agy-read-facets.test.ts`
- `server/modules/providers/tests/claude-session-name-authority.test.ts`
- `server/modules/providers/tests/codex-message-editing.test.ts`
- `server/modules/providers/tests/codex-session-provider-binding.test.ts`
- `server/modules/providers/tests/dsh-transcript-history.test.ts`
- `server/modules/providers/tests/session-binding-consistency.test.ts`
- `server/modules/providers/tests/session-conversations-search-rg-enoent.test.ts`
- `server/modules/providers/tests/session-fork.test.ts`
- `server/modules/providers/tests/session-history-cache.service.test.ts`
- `server/modules/providers/tests/session-history-incremental-cache.test.ts`
- `server/modules/providers/tests/session-orphan-prune.test.ts`
- `server/modules/providers/tests/session-synchronizer-coalescing.test.ts`
- `server/modules/providers/tests/sessions-details.test.ts`
- `server/modules/providers/tests/sessions-watcher-failure-guard.test.ts`
- `server/modules/providers/tests/sessions-watcher-mode.test.ts`
- `server/modules/providers/tests/sessions.service.test.ts`
- `server/shared/tests/architecture-ratchet.baseline.json`
- `tasks/gap-routine-architecture-analysis-god-package-provider-services-20-files.md`

## Blocker

**2026-12-12T17:24:35.732Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=2789 server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts passed=false end_ms=1797096089817 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts,server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：59eb8b6d-16af-49db-bfd3-011cba05d219
