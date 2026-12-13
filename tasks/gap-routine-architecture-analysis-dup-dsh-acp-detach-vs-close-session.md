---
id: gap-routine-architecture-analysis-dup-dsh-acp-detach-vs-close-session
title: "architecture-analysis: archguard_detect_duplicates(scope=bcc56acf) group
  1f2cdf82e01068e9: two 21-line / 9-statement / 181-token methods in the same
  DSH driver class are byte-ident"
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
archguard_detect_duplicates(scope=bcc56acf) group 1f2cdf82e01068e9: two 21-line / 9-statement / 181-token methods in the same DSH driver class are byte-identical after comment and literal normalization (settleTurn -> settleSession -> closeDshProviderSession -> bookkeeping); only the JSDoc differs. No prior routine finding names this group.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1797178988721` · ts `2026-12-13T16:23:08.721Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- concept_key：`architecture-analysis|dup-dsh-acp-detach-vs-close-session`
- 观测符号：`detachSession`、`closeOneSession`
- 涉及文件：
- `server/modules/providers/list/dsh/acp/driver.ts:292`
- `server/modules/providers/list/dsh/acp/driver.ts:315`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract a shared protected settleAndCloseSession(session, message) helper and have detachSession/closeOneSession delegate to it; AC: group 1f2cdf82e01068e9 disappears from archguard_detect_duplicates(scope=bcc56acf) and the dsh provider tests stay green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `architecture-analysis|dup-dsh-acp-detach-vs-close-session` 不再以同一 concept_key 复发（同 routine + concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-13T16:23:08.721Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-dsh-acp-detach-vs-close-session`（routine `architecture-analysis`，runId `architecture-analysis-1797178988721`）所描述的问题被复核并处置
  - 复核：在 develop 上 `detectDuplicates(root, ['server'], {includeTests:false, trackedOnly:true})` 复现 group `1f2cdf82e01068e9`，成员正是 `detachSession@driver.ts:292` 与 `closeOneSession@driver.ts:315`，与 finding 逐字一致。
  - 处置：抽出 `protected async settleAndCloseSession(session, message)`（turn 结算 → 权限结算 → 关闭 provider session → 清理 map），两个入口改为委托调用。
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案
  - 结论：已修掉。同一 A/B 命令在修复后的 worktree 上 `groups=0`，目标 group 消失，见 `## 验证记录`。

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 验证记录
- L_D archguard duplicates: scope=bcc56acf groups=1→0; group=1f2cdf82e01068e9 on develop(main), groups=0 on task worktree after fix
- dsh provider tests: pass=30 fail=0 (dsh-resident-acp + dsh-contract + dsh-permission-bridge, tsx --test)
- typecheck: `tsc --noEmit -p server/tsconfig.json` exit=0
- detection A/B: `detectDuplicates(root, ['server'], {includeTests:false, trackedOnly:true})` run on `/data/home/yale/work/claudecodeui` (pre-fix) and on the task worktree (post-fix)

## Touches
- `server/modules/providers/list/dsh/acp/driver.ts`
- `tasks/gap-routine-architecture-analysis-dup-dsh-acp-detach-vs-close-session.md`