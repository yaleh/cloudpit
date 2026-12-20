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

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-providers-tests-helpers`（routine `architecture-analysis`，runId `architecture-analysis-1797749164167`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/tests/helpers/providerRuntimeContract.ts`
- `server/modules/providers/tests/helpers/fake-dsh-executable.ts`
- `server/modules/providers/tests/helpers/fake-codebuddy-executable.ts`
- `server/modules/providers/tests/helpers/fake-agy-executable.ts`
- `tasks/gap-routine-architecture-analysis-god-package-providers-tests-helpers.md`