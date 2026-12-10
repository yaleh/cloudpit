---
id: gap-routine-architecture-analysis-god-package-providers-services
title: "architecture-analysis: Fresh archguard god-package reading of scope
  bcc56acf: modules/providers/services is 17 files / 29 entities with
  entity-relation fanOut 209 and fanIn 1 (only"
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
Fresh archguard god-package reading of scope bcc56acf: modules/providers/services is 17 files / 29 entities with entity-relation fanOut 209 and fanIn 1 (only the provider registry depends on it) — a one-way hub that also supplies the closing leg of the new providers SCC at session-synchronizer.service.ts:153/:195; it mixes provider-runtime, sessions, MCP and voice/activity services in one flat package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796944839929` · ts `2026-12-10T23:20:39.929Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`synchronizeDshOwnerSessions`、`DshSessionSynchronizer`、`SessionSynchronizerService`
- 涉及文件：
- `server/modules/providers/services/session-synchronizer.service.ts:1`
- `server/modules/providers/services/sessions.service.ts:1`
- `server/modules/providers/services/provider-runtime.service.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split server/modules/providers/services into services/providers/ (provider-runtime, provider-models, provider-auth, provider-capabilities, provider-commands, token-usage), services/sessions/ (sessions, session-synchronizer, sessions-watcher, session-history-cache, conversations-search) and services/runtime/ with an index barrel; land it together with the cycle fix so the new port replaces the dynamic list/dsh import rather than preserving it.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-10T23:20:39.929Z

## Disposition

**复核（同一件仪器，两棵树各取一次读数）**：archguard 0.1.45 的 `detect_god_packages` 口径 = `buildTypeScriptGodPackageMetrics`（`computePackageFanMetricsFromRelations` 的 entity-relation fanIn/fanOut + `engine.getPackageStats()` 的 file/entity 数），阈值 minFanIn 5 / minFanOut 20 / minFiles 20 / minEntities 50。

- **committed tree**（本任务 worktree；merge `develop` 后 HEAD `c9f4ee0a1`，develop `3e785024b`）：新分析 scope `78b5bd59`，generatedAt `2026-12-10T23:47:00Z`，server entities=1828。`modules/providers/services` = **files 17 / entities 27 / fanIn 1 / fanOut 203**，reason 仅 `[highFanOut]`（17<20、27<50、1<5 —— 三条尺寸/扇入阈值全部未触发）。merge 前（HEAD `0d29c29ed`，scope 同键 generatedAt `23:42:30Z`）读数逐字相同；develop 增量只碰 `providers/list/agy|codebuddy` 与 `providers/shared/base`，未碰 `providers/services/`。
- **main checkout 工作树（含未提交 WIP）**：scope `bcc56acf`，server entities=1827。`modules/providers/services` = **files 17 / entities 29 / fanIn 1 / fanOut 209** —— 与 finding 的 17/29/209/1 **逐字一致**，且 entities=1827 与探针质量轮记录（`.quay/quality-round.jsonl` round 1941）的 `inventory.server_entities=1827` 相同；差量 +2 entities / +6 relations 正是主检出 WIP 的新增内容。

**finding 的 SCC 腿在已提交树上不存在**：finding 点名的 `session-synchronizer.service.ts:153/:195` 动态 `import('@/modules/providers/list/dsh/sessions.js')` 只存在于主检出未提交工作树；committed 文件在 `:153` 是 `synchronizeProviderFile(provider, filePath)`，它走 `readProviderRegistryPort().resolveProvider(provider).sessionSynchronizer.synchronizeFile(filePath)` 的 port 接缝，没有任何 list/dsh 导入；`git ls-files server/modules/providers/dsh-settings/` = 0。即 finding 要求「land it together with the cycle fix so the new port replaces the dynamic list/dsh import」——该 port 在 committed 树上**已经**替代了动态导入。

**处置结论：已有机制在管、失败在哪一步**（⛔ 不是「已注意到」）：

- **已有机制在管**：
  - 尺寸轴已由既有任务 `gap-routine-architecture-analysis-server-providers-services-god-package`（status: done，实现提交 `abbe3af13`）拆掉：files 24→17、entities 54→27；`runtime/`（5 files）、`sessions/`（4）、`claude-activity/`（6）三个子包 + barrel 已在位。本任务无需重复拆分。
  - 环轴由 AC-394 的 committed 棘轮 `server/shared/tests/server-import-cycle-budget.test.ts` 守着；在 merged committed 树实跑 14/14 pass，目录级 `sccs=[]`（`files=796 staticEdges=3228 dynamicEdges=4 nodes=124`；merge 前 `0d29c29ed` 为 792/3212，增量来自 develop 新增的 4 个 `providers/shared/base` 文件）。
  - `architecture-ratchet` 继续按路径钉住搬家文件的 oversize / moduleMutableState。
  - architecture-analysis 例程自身每轮复核；本任务就是它对同一 package 的复发性立案。

- **失败在哪一步**（两处，均有读数）：
  1. **探针输入作用域**：12-10 这一轮分析读的是主检出**工作树**（含 untracked `dsh-settings/` 与未提交修改），不是已提交 ref —— 因此 finding 的 29 entities / 209 relations 与 `:153/:195` 只在 WIP 成立；committed 树是 27 entities / 203 relations，且无该 SCC 腿。
  2. **metric 语义**：committed 树剩余的 `highFanOut=203` 是 entity-relation 计数（每一对跨目录实体关系 +1），不是尺寸缺陷。用同一 scope 的逐文件投影：`session-conversations-search.service.ts` fanOut=47、`provider-models.service.ts`=43、`provider-runtime.service.ts`=27、`sessions-watcher.service.ts`=27、`agy-model-repair.service.ts`=20 —— 任一文件单独成包就已 ≥20，因此 requested 的目录拆分只会把「包内关系」改写成「跨包关系」，新子包仍会被同一阈值点名（现成的 `claude-activity/` 子包 fanOut=32 即为例证）。

- **requested 拆分还会撞 AC-394 的目录 SCC**：`sessions.service.ts:9` import `provider-capabilities.service.js`，`provider-runtime.service.ts:9` import `sessions.service.js`。按 requested action 把 provider-* 放进 `services/providers/`、sessions 放进 `services/sessions/`，就得到 `services/providers ⇄ services/sessions` 二成员目录 SCC，直接把 `sccs=[]` 棘轮读红（上一轮拆分把 `session-conversations-search` 留在包根正是同一约束）。

**因此**：已提交树上没有可断的环腿、没有超尺寸的 god-package、port 接缝已替代动态导入；剩余 `highFanOut` 是耦合计数而非可机械消除的尺寸问题，且 requested 的拆分既降不下该读数又会引入新的目录 SCC。若仍要降 fanOut，正确做法是设计级的 port/间接层改造（另立任务、带自己的 AC 与读数），⛔ 不是 god-package 目录拆分。

- L_G server-import-cycle-budget: cycles=0 files=796 staticEdges=3228 dynamicEdges=4 directorySccs=0 nodes=124

**复跑命令（本任务 worktree，merge `develop` 后 HEAD `c9f4ee0a1`）**：
- `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts` → `tests 14 / pass 14 / fail 0`，目录级 `sccs=[]`、`[ac394] nodes=124 unresolvedInternal=17 nonLiteralDynamic=2`。
- `node /home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze --lang typescript --sources server --work-dir <外部目录> --diagrams package --format json` → scope `78b5bd59`；god-package 读数由 `detect_god_packages` 的同一实现算出（committed: 17/27/1/203 `[highFanOut]`；同一命令跑主检出工作树 → scope `bcc56acf` 17/29/1/209，复现 finding）。
- `git ls-files server/modules/providers/dsh-settings/` → 0；worktree `session-synchronizer.service.ts` 无 `list/dsh/sessions` 命中。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-providers-services`（routine `architecture-analysis`，runId `architecture-analysis-1796944839929`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/modules/providers/services/sessions.service.ts`
- `server/modules/providers/services/provider-runtime.service.ts`
- `tasks/gap-routine-architecture-analysis-god-package-providers-services.md`