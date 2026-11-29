---
id: gap-routine-architecture-analysis-dup-sessions-project-path-queries
title: "architecture-analysis: archguard group fdedf0c1 (14 lines / 61 tokens):
  both methods repeat normalizeProjectPath + the same SESSION_ROW_COLUMNS SELECT
  + normalizeSessionRows; the o"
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
archguard group fdedf0c1 (14 lines / 61 tokens): both methods repeat normalizeProjectPath + the same SESSION_ROW_COLUMNS SELECT + normalizeSessionRows; the only difference is the `AND isArchived = 0` predicate.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795866607403` · ts `2026-11-28T11:50:07.403Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`getSessionsByProjectPath`、`getSessionsByProjectPathIncludingArchived`
- 涉及文件：
- `server/modules/database/repositories/sessions/sessions.db.ts:1244`
- `server/modules/database/repositories/sessions/sessions.db.ts:1263`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Add one private queryByProjectPath(projectPath, includeArchived) helper and delegate both public methods; AC: group fdedf0c1 gone and sessions repository/service tests green with archived-row cleanup still covered.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-28T11:50:07.403Z

## 处置（处置结论可核：修掉）
在 `server/modules/database/repositories/sessions/sessions.db.ts` 增加一个模块私有的
`queryByProjectPath(projectPath, includeArchived)`（不导出，故不进入 `sessionsDb` 的导出面、也不增
entityCount）：它做 `normalizeProjectPath` + 同一 `SESSION_ROW_COLUMNS` SELECT + `normalizeSessionRows`，
唯一差异由 `includeArchived` 决定是否拼 `AND isArchived = 0`。两个公开方法改成一行委托：

- `getSessionsByProjectPath` → `queryByProjectPath(projectPath, false)`
- `getSessionsByProjectPathIncludingArchived` → `queryByProjectPath(projectPath, true)`

归档行语义未变：永久删除项目仍能看到含归档行的全集（`project-delete.service.ts` 的清理路径保持覆盖），
活跃视图仍只看到 `isArchived = 0` 的行。依赖方法原 SQL 语义的两条读法（`= ?` 参数化 + 归档谓词）
在 helper 内保持原样，含空/未命中路径返回空数组的行为也不变。

## 验证记录
判据均在任务 worktree
`/data/home/yale/work/claudecodeui-worktrees/gap-routine-architecture-analysis-dup-sessions-project-path-queries`
（分支 `task/gap-routine-architecture-analysis-dup-sessions-project-path-queries`，基于 develop `c82889328`）实跑。

- 重复组实测（archguard 0.1.45，`dist/parser/function-fingerprint.js` 的 `fingerprintSourceText` +
  与 `groupDuplicates` 相同的 hash 分组规则，分别对 develop 版文件副本与本任务实现副本计算）：
  - before（develop 版 `sessions.db.ts`）：文件内 4 个重复组；命中组 **`fdedf0c1d34dbb5c`**，tokens=61，
    成员 `getSessionsByProjectPath@1244-1257`、`getSessionsByProjectPathIncludingArchived@1263-1275` ——
    与 finding 的 group id 逐字一致；
  - after（本任务版）：文件内 3 个重复组；两个方法各自 hash 为 `71ae24b4e5a67f26`、
    `dd3cc38faa915a2f`（各 14 tokens），**没有任何重复组包含这两个方法** ⇒ group `fdedf0c1` 已消失。
- `server/modules/database/tests/sessions.db.integration.test.ts`：9/9 pass，其中
  `session archive queries hide archived rows from active project views` 同时断言
  `getSessionsByProjectPath` 只返回活跃行、`getSessionsByProjectPathIncludingArchived` 返回活跃+归档全集，
  归档行清理语义仍被覆盖。
- 关联项目/会话服务测试 4 文件 21/21 pass：`projects-session-filter.integration.test.ts`、
  `projects-session-fetch-cycle.test.ts`、`project-management.service.test.ts`、
  `sessions-name-source.integration.test.ts`。
- `npx tsc --noEmit -p server/tsconfig.json`：仅剩 2 条与本改动无关的既有错
  `shared/asr/list/sensevoice-core/index.ts(24,38)/(25,64): TS2307 Cannot find module '@falcon/sensevoice/node-production'`
  —— develop 侧已由 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 立案，非本任务引入。
- `server/shared/tests/architecture-ratchet.test.ts`：6/6 pass；`sessions.db.ts` 1430 行 < 基线 1433（AC4
  证明低于基线为绿、打印可下调基线），未改基线文件。
- 反漂移：`anti-drift-touches-check --task gap-routine-architecture-analysis-dup-sessions-project-path-queries
  --merge-target develop` → `ANTI-DRIFT OK … 1 actual file(s), all within declared Touches (2 glob(s))`。

## ADR-007 读数
- L_G archguard duplicates: groups=3 (was 4), eliminated_tokens=61, group=fdedf0c1d34dbb5c
  说明：该读数由上面「验证记录」的同一实例在 develop 版与本任务版文件上各算一次得到；L_D 轴本任务无文档侧增量，仍暗。

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-sessions-project-path-queries`（routine `architecture-analysis`，runId `architecture-analysis-1795866607403`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/database/repositories/sessions/sessions.db.ts`
- `tasks/gap-routine-architecture-analysis-dup-sessions-project-path-queries.md`

## Blocker

**2026-11-29T11:29:22.730Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts:   AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad.test.ts,server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：12f0de13-1490-4bf6-8eb0-db0d1113f91e
