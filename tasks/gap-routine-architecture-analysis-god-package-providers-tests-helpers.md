---
id: gap-routine-architecture-analysis-god-package-providers-tests-helpers
title: "architecture-analysis: fresh scope bcc56acf (2026-12-20T06:48:17Z,
  staleness=fresh): 5 files / 54 entities / fanIn 0 / fanOut 75, the only
  package under providers/tests flagged too"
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
fresh scope bcc56acf (2026-12-20T06:48:17Z, staleness=fresh): 5 files / 54 entities / fanIn 0 / fanOut 75, the only package under providers/tests flagged tooManyEntities — 66 exports over 1,964 lines of per-provider fake executables sharing one runtime-contract scaffold

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797749164167` · ts `2026-12-20T06:46:04.167Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-providers-tests-helpers`
- 观测符号：`providerRuntimeContract`、`fakeDshExecutable`、`fakeCodebuddyExecutable`、`fakeAgyExecutable`
- 涉及文件：
- `server/modules/providers/tests/helpers/providerRuntimeContract.ts:1`
- `server/modules/providers/tests/helpers/fake-dsh-executable.ts:1`
- `server/modules/providers/tests/helpers/fake-codebuddy-executable.ts:1`
- `server/modules/providers/tests/helpers/fake-agy-executable.ts:1`
- kind：`god-package`
- verdict：`CONFIRMED`

## Requested action
split per provider family (fake-<provider>-executable.ts) leaving providerRuntimeContract.ts as a dependency-free leaf; AC: a re-analyzed archguard_detect_god_packages on bcc56acf no longer lists modules/providers/tests/helpers, and `node --test server/modules/providers/tests` stays green

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-providers-tests-helpers` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-20T06:46:04.167Z

## Disposition

**复核（同一件仪器，两棵树各取一次读数，均逐字复现 finding 的 5/54/0/75）**

- **committed develop 树**（本任务 worktree，HEAD `6ef1fc704`）：archguard 0.1.45 `analyze --lang typescript --sources server` → scope `1b32f464`，server entities=2398 / relations=12456。用 `detect_god_packages` 的同一实现（`buildTypeScriptGodPackageMetrics` + `evaluateGodPackages`，阈值 minFanIn=5 / minFanOut=20 / minFiles=20 / minEntities=50）读数：`modules/providers/tests/helpers` = **files 5 / entities 54 / fanIn 0 / fanOut 75**，reasons = **`[highFanOut, tooManyEntities]`**，且是全 server scope **唯一** `tooManyEntities` 包。
- **主检出工作树**（finding 点名的 scope `bcc56acf`）：server entities=2398 / relations=12456，同包同读数 5/54/0/75，逐字复现。两棵树一致 —— 主检出 `server/` 无未提交改动（`git status --short` 只有 `.quay/profiles.yml` 在 server/ 之外）⇒ 该 finding 不是未提交 WIP 伪影。

**逐轴判定：两个 reason 都不是可拆的尺寸缺陷**

1. **`highFanOut=75` 是仪器伪影。** `computePackageFanMetricsFromRelations` 对每条 relation 取 `extractPackageName(target)` 归包；本包 107 条出边中 **69 条 target 不是路径形状**（裸类型名/字面量：`ContractViolation`、`ProviderRuntimeContractFixture`、`"allow-once"`、`readonly string` …），被当成独立“包”计税；扣掉 32 条同包出边后 fanOut = 107 − 32 = 75，**真正跨包出边只有 6 条**。同一归包方式让 fanIn 恒 0：**没有任何一条 relation 的 target id 以本包路径开头**（`import { createFakeAgySandbox } from './helpers/…'` 的 target 解析成裸 binding）。⇒ `fanIn 0 / fanOut 75` 属 probe 规格已记载的 `(root)` 同类“名字空间不相交”伪读数，⛔ 不能当耦合证据。
2. **`tooManyEntities=54` 只超默认阈值 4，且拆分只搬家不减少。** 逐文件实体数：`providerRuntimeContract.ts`=18、`fake-dsh-executable.ts`=15、`fake-codebuddy-executable.ts`=10、`fake-agy-executable.ts`=8、`ready-prompt-copy.ts`=3（合计 54）。按 requested action 把三个 fake 移进 per-provider 子目录后，根包降到 21 entities（`tooManyEntities` 清除），但**根包 fanOut = 37（contract）+ 2（ready-prompt）= 39 ≥ 20，`modules/providers/tests/helpers` 仍会被列出（`highFanOut`）**；再把 `providerRuntimeContract.ts` 也移进子目录，只是把同一个 39-fanOut 读数搬到新子包（`…/contract`）。⇒ requested action 的 AC「re-analyzed … no longer lists modules/providers/tests/helpers，同时 leaving providerRuntimeContract.ts」在仪器口径下**不可满足**；39 的构成正是上面第 1 条的伪影，任何持有该 contract 的目录都清不掉。

**已有机制在管 / 失败在哪一步**

- **已有机制在管**：本包形状由 `gap-provider-runtime-contract-suite` 的设计约束管理 —— 提交 `938fd7a9b refactor(providers): parameterise the agy/codebuddy/dsh runtime contract` 故意把三方共享 runtime envelope 收敛成**一份** `providerRuntimeContract.ts` scaffold（文件头明写 “a fourth provider is a fixture, not a copy-paste”），把三份 bespoke 断言折叠成一份；按 provider family 再拆散与这次收敛方向相反。结构约束侧由 `server/shared/tests/server-import-cycle-budget.test.ts`（AC-394）守住：本包不在任何目录环内（`directorySccs=0`），因此也不需要靠拆分破环。
- **失败在哪一步**：失败在**仪器**这一步，而非目录结构 —— archguard 的 `computePackageFanMetricsFromRelations`/`extractPackageName` 把非路径限定的 relation target（本地类型名、字面量、import binding）同时计入 fanOut 且永不归入 fanIn，任何持有类型声明的目录因此结构性清不掉 `highFanOut`；`tooManyEntities` 则用默认 50 阈值套在 test-only helper scaffold 上（超 4 个 interface/function），拆分只能把实体搬到子包。正确修法属于 archguard 的 relation-target 归一化（或对 `**/tests/**` helper 包另立阈值/口径），⛔ 不是拆 `server/modules/providers/tests/helpers`。

**无产品代码变更**（故判据绿）：本任务 worktree 上 `tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/{provider-runtime-contract,agy-contract,codebuddy-contract,dsh-contract}.test.ts` → **62 pass / 0 fail**；`server/shared/tests/server-import-cycle-budget.test.ts` → **16 pass / 0 fail**。Touches 列出的 4 个 helper 文件与 fan-in 前的 committed develop 逐字一致。

**复跑命令**：
- `node /home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js analyze --lang typescript --sources server --work-dir <dir> --diagrams package --format json`（worktree 内）→ scope `1b32f464`；读数用同一 `evaluateGodPackages` + `buildTypeScriptGodPackageMetrics` 计算。
- `./node_modules/.bin/tsx --tsconfig server/tsconfig.json --test server/shared/tests/server-import-cycle-budget.test.ts`

- L_G server-import-cycle-budget: cycles=0 files=1014 staticEdges=4153 dynamicEdges=10 directorySccs=0 nodes=141

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `god-package-providers-tests-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1797749164167`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/tests/helpers/providerRuntimeContract.ts`
- `server/modules/providers/tests/helpers/fake-dsh-executable.ts`
- `server/modules/providers/tests/helpers/fake-codebuddy-executable.ts`
- `server/modules/providers/tests/helpers/fake-agy-executable.ts`
- `tasks/gap-routine-architecture-analysis-god-package-providers-tests-helpers.md`