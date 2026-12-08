---
id: gap-routine-architecture-analysis-dup-agy-secret-file-readers
title: "architecture-analysis: archguard group 500cc4ea (103 tokens / 14 lines):
  readAgyProfileSecret and readAgyEndpointSecret are identical
  trim/empty→null/ENOENT→null secret-file reader"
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
archguard group 500cc4ea (103 tokens / 14 lines): readAgyProfileSecret and readAgyEndpointSecret are identical trim/empty→null/ENOENT→null secret-file readers differing only by the AppError code literal, which the normalizer erases.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`readAgyProfileSecret`、`readAgyEndpointSecret`
- 涉及文件：
- `server/modules/providers/agy-settings-store.ts:199`
- `server/modules/settings/agy-custom-endpoint.store.ts:177`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract readSecretFile(secretFile, errorCode) into server/shared/settings and call it from both stores; AC: one try/catch implementation, both stores' secret-read tests green and the two per-surface error codes preserved.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## 处置记录
结论：**已修掉**（不是「已有机制在管」）。

- 唯一实现：`server/shared/settings/settings-file.ts` 新增 `readSecretFile(secretFile, errorCode)` —— 一处 try/catch：trim、空文件→`null`、`ENOENT`→`null`、其它读失败抛 `AppError`（`statusCode: 500`，code 由调用方给）。
- 两个公开包装保留各自 surface 的错误码：`readAgyProfileSecret` → `AGY_PROFILE_SECRET_READ_FAILED`；`readAgyEndpointSecret` → `AGY_ENDPOINT_SECRET_READ_FAILED`。两个 store 现在各只有一行委托，不再各带一份 try/catch。

实跑读数（worktree，commit d69545c19）：

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-settings.test.ts server/modules/providers/tests/agy-custom-endpoint.test.ts` → tests 15 / pass 15 / fail 0。
- 相邻 agy 判据 `agy-profile-load-fail-closed` + `agy-read-facets` + `agy-contract` → tests 36 / pass 36 / fail 0。
- `server/shared/tests/settings-file.test.ts` → tests 15 / pass 15 / fail 0。
- `server/shared/tests/architecture-ratchet.test.ts` → tests 6 / pass 6 / fail 0（`settings-file.ts` 仍 < 800 行，oversize 未增）。
- `npm run typecheck`（tsconfig + server + scripts）→ exit 0。
- 语义探针：blank→null、missing(ENOENT)→null、`"  sk-test-123 \n"`→`"sk-test-123"`；不可读路径（EISDIR）两 surface 分别抛 `AGY_PROFILE_SECRET_READ_FAILED` / `AGY_ENDPOINT_SECRET_READ_FAILED`（status 500）。

## ADR-007 暗轴
该轴仍暗,理由:本次只把既有两个相同 secret-reader 抽取进既有 shared/settings 文件，不新增包、目录或导入边，L_D/L_G 无可量读数

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-agy-secret-file-readers`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/providers/agy-settings-store.ts`
- `server/modules/settings/agy-custom-endpoint.store.ts`
- `server/shared/settings/settings-file.ts`
- `tasks/gap-routine-architecture-analysis-dup-agy-secret-file-readers.md`

## Blocker

**2026-12-08T12:13:21.821Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge:    M server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- run_id：wk-prod-anchor
- session_id：8b274e43-420e-4eb6-8499-1f58d079671c
