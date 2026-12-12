---
id: gap-routine-architecture-analysis-god-package-provider-claude-50-entities
title: "architecture-analysis: scope bcc56acf: 19 files / 50 entities / 9,726
  lines, fanIn 6 fanOut 366 (highFanIn/highFanOut/tooManyEntities);
  claude-runtime 2,141, claude-sessions 1,838 "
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
scope bcc56acf: 19 files / 50 entities / 9,726 lines, fanIn 6 fanOut 366 (highFanIn/highFanOut/tooManyEntities); claude-runtime 2,141, claude-sessions 1,838 and claude-host-driver 1,687 are distinct facets re-exported through server/modules/providers/index.ts

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797092555516` · ts `2026-12-12T16:22:35.516Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|god-package-provider-claude-50-entities`
- 观测符号：`claudeQueryFactory`、`TOOLS_REQUIRING_INTERACTION`、`resolveToolApproval`、`readSessionTurn`、`mapCliOptionsToSDK`
- 涉及文件：
- `server/modules/providers/list/claude/claude-runtime.provider.ts:183`
- `server/modules/providers/list/claude/claude-sessions.provider.ts:1`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts:1`
- `server/modules/providers/index.ts:177`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Follow the existing lifecycle/ and transcript/ precedent: regroup runtime/sessions/host-driver facets into claude/{runtime,sessions,host-driver}/ subpackages, re-point providers/index.ts re-exports, and split the three >1.5k-line files as part of the move (their oversizeFiles baseline entries are path-keyed, so reduce line counts before/while relocating).

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|god-package-provider-claude-50-entities` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-12T16:22:35.516Z

## AC
- [ ] `.quay/routine-findings.jsonl` 中 finding `god-package-provider-claude-50-entities`（routine `architecture-analysis`，runId `architecture-analysis-1797092555516`）所描述的问题被复核并处置
- [ ] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [ ] 上面的判据实跑通过
- [ ] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/list/claude/claude-runtime.provider.ts`
- `server/modules/providers/list/claude/claude-sessions.provider.ts`
- `server/modules/providers/list/claude/claude-host-driver.provider.ts`
- `server/modules/providers/index.ts`
- `tasks/gap-routine-architecture-analysis-god-package-provider-claude-50-entities.md`