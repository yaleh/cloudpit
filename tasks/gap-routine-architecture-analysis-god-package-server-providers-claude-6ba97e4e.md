---
id: gap-routine-architecture-analysis-god-package-server-providers-claude-6ba97e4e
title: "architecture-analysis: server scope bcc56acf (fresh):
  modules/providers/list/claude is 19 direct files / 49 entities / 76 methods /
  9,678 LOC; entity-relation fanOut 362 (highest i"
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
server scope bcc56acf (fresh): modules/providers/list/claude is 19 direct files / 49 entities / 76 methods / 9,678 LOC; entity-relation fanOut 362 (highest in server) and module-graph fanOut 14 — provider adapter, SDK resident runtime, resident-outcome handlers and token-usage summarizers share one flat package.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796817371148` · ts `2026-12-09T11:56:11.148Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`ClaudeRuntimeState`、`createSdkResidentProcess`、`ClaudeResidentHostDriver`、`ClaudeProvider`、`ClaudeSessionsProvider`、`createDefaultClaudeResidentLifecycleOutcomeRegistry`、`summarizeClaudeTokenUsage`
- 涉及文件：
- `server/modules/providers/list/claude/claude-runtime.provider.ts:1`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:1`
- `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts:1`
- `server/modules/providers/list/claude/claude-session-synchronizer.provider.ts:1`
- `server/modules/providers/list/claude/claude-token-usage.provider.ts:1`
- `server/modules/providers/list/claude/claude.provider.ts:1`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
extract the resident runtime trio (claude-runtime / claude-host-driver / claude-resident-outcome*) into claude/resident/ and token-usage + transcript-format into claude/telemetry/; keep claude.provider.ts + the provider-interface files at the root; AC: each leaf <=19 files / <=49 entities, the provider registry still resolves every Claude capability, claude provider tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-09T11:56:11.148Z

## Disposition (re-verified 2026-12-09; 已有机制在管、失败在关系维)

**复核（任务起点树 = develop `16515d90c`；同一 instrument：archguard 0.1.45 `analyze -s server --lang typescript --work-dir /tmp/ag-claude-split-before-546891 --no-cache` + `query --package-stats`；包 fan 读数用同一 `computePackageFanMetricsFromRelations` 公式，并用 `evaluateGodPackages` 复现 `detect_god_packages` 的 reasons）：**

- `modules/providers/list/claude` = 19 files / 49 entities / 76 methods / 9,678 LOC；fanIn 6 / fanOut 362；`evaluateGodPackages` reasons = `[highFanIn, highFanOut]`。finding 的四个数字逐项一致，finding 在当前树仍然成立。

**处置结论：已有机制在管，失败在关系维（不另做拆分）。**

- **体量维已达标（finding 自己的 AC 臂）：** `modules/providers/list/claude` 19 files / 49 entities，`lifecycle/` 18 / 46，`transcript/` 1 / 4 —— 三个 leaf 全部 ≤19 files / ≤49 entities。这正是上一轮已 done 任务 `gap-routine-architecture-analysis-god-package-server-providers-claude` 的交付读数（`bee17aad9` host driver→lifecycle 基类链、`3b9a9f5bf` lifecycle 类型/运行时、`49b57dd5f` transcript leaf，三者逐一 `git merge-base --is-ancestor … develop` 为真）。本轮 finding 报的 19/49 是该交付后的读数，不是拆分前的 19/73。
- **失败在哪一步：** 剩下的 `highFanIn`(6≥5) 与 `highFanOut`(362≥20) 是**实体关系维**读数，不是体量维。目录拆分不降低跨包实体关系——同一条调用在两端落进不同目录时就由 intra-package 变成 cross-package，只是把计数换到新包名下；上一轮实测已把 432→355 记为 residual，不声称可降。
- **suggestedAction 的 resident/ + telemetry/ 拆分经同一 instrument 预测（对同一 `arch.json` 的根源文件按目标包重算）：** root fanOut 362 → 158，`resident/` 185，`telemetry/` 19。root 仍 `highFanIn+highFanOut`，`resident/` 仍 `highFanOut`(185≥20) ⇒ 拆分只把 flag 从根搬到新包，不消除 finding 的机械判据，故不落地该拆分（与既有结论 god-package-split-lowers-size-not-relation-fanout 一致：size 可被目录拆分降低，relation fan 不会）。
- **`transcript-format` 的实现在 `lifecycle/claude-transcript-format.ts`，根 `claude-transcript-format.ts` 是 0 实体的兼容 shim：** 即便按 telemetry 分组搬走其实现，根的 file/entity 读数也不变（shim 计 0 实体；fileCount 仍计 shim）。
- **关系/语义维没有机械判据：** archguard 的 god-package 判据是阈值（files/entities/fanIn/fanOut），不度量「职责是否分家」；「平铺包」是语义分组意见。上一轮已把 turn/lifecycle 协作实体迁入 `lifecycle/`，本轮不重复搬动已稳定的边界，也不以改阈值/改名制造真空绿。
- **未以「已注意到」结案：** 体量读数、residual fan 读数、registry 解析面与 53 个 claude provider 测试均为实跑证据（见 Evidence）。

## Evidence
- 复核（任务起点树，develop `16515d90c`）：`node /home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze -s server --lang typescript -f json --work-dir /tmp/ag-claude-split-before-546891 --no-cache -c 32`，随后 `query --arch-dir … --scope server --package-stats --package-stats-min-files 1`：
  - `modules/providers/list/claude: files=19, entities=49, methods=76`
  - `modules/providers/list/claude/lifecycle: files=18, entities=46, methods=104`
  - `modules/providers/list/claude/transcript: files=1, entities=4, methods=0`
- LOC：`server/modules/providers/list/claude/` 下 19 个直属 `*.ts` 合计 9,678 行，与 finding 一致。
- 同一 `arch.json`（server scope：1624 entities / 8593 relations）以 `computePackageFanMetricsFromRelations` + `evaluateGodPackages`(minFanIn 5 / minFanOut 20 / minFiles 20 / minEntities 50) 复现：`modules/providers/list/claude` fanIn 6 / fanOut 362 / reasons `[highFanIn, highFanOut]`；`lifecycle` fanIn 61 / fanOut 126 / reasons `[highFanIn, highFanOut]`；`transcript` fanIn 3 / fanOut 4 / reasons `[]`。
- 拆分预测（同一 relations；resident=claude-runtime / claude-host-driver / claude-resident-lifecycle-outcome-handlers，telemetry=claude-token-usage）：root 158 / resident 185 / telemetry 19 ⇒ resident 仍 ≥ minFanOut，root 仍 ≥ minFanIn+minFanOut。
- 祖先核验：`git merge-base --is-ancestor bee17aad9 develop`、`… 3b9a9f5bf develop`、`… 49b57dd5f develop` 全部为真。
- Provider registry 能力面（tsx 运行期探针，工厂默认 env）：`providerRegistry.resolveProvider('claude')` → `id=claude`；facets 13/13 present（runtime, models, mcp, auth, skills, sessions, sessionSynchronizer, shell, tokenUsage, fork, rename, hostDriver, residentHostDriver），`missing=none`，`hostDriverClass=ClaudeResidentHostDriver`。
- Claude provider 测试（全部 53 个 `server/modules/providers/tests/claude-*.test.ts`，分 4 批 `npx tsx --tsconfig server/tsconfig.json --test --test-concurrency=4`，剥离宿主 live env）：80 + 33 + 60 + 128 = **301 pass / 0 fail / 3 skipped**。
- 探针只立案不执行：本轮复核、读数与测试全部由派发链（worker 会话）执行，例程未代跑。

## ADR-007 dark-axis record
- L_G archguard: cycles=0 entities=1624 relations=8593 scope=server

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-server-providers-claude`（routine `architecture-analysis`，runId `architecture-analysis-1796817371148`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/list/claude/claude-resident-lifecycle-outcome-handlers.ts`
- `server/modules/providers/list/claude/claude-session-synchronizer.provider.ts`
- `server/modules/providers/list/claude/claude-token-usage.provider.ts`
- `server/modules/providers/list/claude/claude.provider.ts`
- `tasks/gap-routine-architecture-analysis-god-package-server-providers-claude-6ba97e4e.md`