---
id: gap-routine-architecture-analysis-dup-resolve-error-message
title: "architecture-analysis: Two 11-line (archgroup 3da66c9d, 49 tokens)
  error→message normalizers under different names in the same projects feature."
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
Two 11-line (archgroup 3da66c9d, 49 tokens) error→message normalizers under different names in the same projects feature.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1795607312212` · ts `2026-11-25T11:48:32.212Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`resolveRouteErrorMessage`、`resolveErrorMessage`
- 涉及文件：
- `server/modules/projects/projects.routes.ts:69`
- `server/modules/projects/services/project-clone.service.ts:99`
- kind：`duplicate-code`
- verdict：`real-duplication`

## Requested action
Keep one resolveErrorMessage in a projects util and import it from both.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-11-25T11:48:32.212Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-resolve-error-message`（routine `architecture-analysis`，runId `architecture-analysis-1795607312212`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## 处置记录

复核（2026-11-29，worktree `gap-routine-architecture-analysis-dup-resolve-error-message`，基线 develop `9fb61777f`）：

- finding 非陈旧快照：本任务引用的 runId `architecture-analysis-1795607312212`（ts `2026-11-25T11:48:32.212Z`，verdict `real-duplication`）的行号在当前树上逐字命中 —— `server/modules/projects/projects.routes.ts:69` 与 `server/modules/projects/services/project-clone.service.ts:99` 各有一个 11 行、逐语句相同的 AppError→Error.message→fallback 阶梯，仅 fallback 文案不同（`Failed to clone repository` / `Unexpected error`）。同 findingId 另有一条 2026-11-24 的 `confirmed` 记录（runId `architecture-analysis-1795520909231`），当时被 rate 闸拒绝，非本任务的载体。
- 仓库已有单一机制：`server/shared/utils/core.ts:114` 的 `errorMessage(failure, fallback)`（引入于 `c241badec`，2026-10-26），server 侧 124 处使用；这两个调用点是漏网，不是「无机制可用」。

处置（修掉，不是「已注意到」）：

- 删除 `resolveRouteErrorMessage`（`projects.routes.ts`）与 `resolveErrorMessage`（`project-clone.service.ts`）。
- 两调用点改用共享 helper，保留各自原 fallback：`errorMessage(error, 'Failed to clone repository')`、`errorMessage(error, 'Unexpected error')`。
- 同函数内原有局部变量 `const errorMessage`（GIT_CLONE_FAILED 分支）重命名为 `cloneFailureMessage`，避免遮蔽导入名（首版改动因此触发 TDZ `Cannot access 'errorMessage2' before initialization`，该文件测试 2 红；改名后 7/7 绿）。
- 新增两臂测试：注册项目抛 `Error` ⇒ `CLONE_PROJECT_REGISTRATION_FAILED` 且消息含原错误文本；抛非 `Error` ⇒ 回落 `Unexpected error`。

读数（均在本 worktree 实跑）：

- `grep -rn "function resolveRouteErrorMessage\|function resolveErrorMessage" server/ --include=*.ts` ⇒ 0 行（exit 1）；11 行克隆体已不存在。
- `grep -rn "errorMessage(" server/modules/projects/ --include=*.ts` ⇒ 2 行，均为共享 helper 调用点。
- `tsx --test server/modules/projects/tests/project-clone.service.test.ts` ⇒ tests 7 / pass 7 / fail 0。
- `tsx --test "server/modules/projects/tests/*.test.ts"` ⇒ tests 33 / pass 33 / fail 0。
- `oxlint` 三个改动文件 ⇒ exit 0。
- `tsc --noEmit -p server/tsconfig.json` 与根 `tsconfig.json` 仅剩 `shared/asr/list/sensevoice-core/index.ts` 的 `TS2307 @falcon/sensevoice/node-production` 两条 —— develop 既有红（ready 任务 `gap-ac332-typecheck-red-sensevoice-core-falcon-import` 负责修复），本 delta 未新增类型错误。

该轴仍暗,理由:本任务处置的是 architecture-analysis 的重复代码 finding，不产出 ArchGuard L_D/L_G 结构读数。

## Touches
- `server/modules/projects/projects.routes.ts`
- `server/modules/projects/services/project-clone.service.ts`
- `server/modules/projects/tests/project-clone.service.test.ts`
- `tasks/gap-routine-architecture-analysis-dup-resolve-error-message.md`

## Blocker

**2026-11-29T12:18:47.063Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=15326 typecheck passed=false end_ms=1795954505647 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=typecheck,typecheck changed=server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts]
- run_id：wk-prod-anchor
- session_id：2d5b6ec8-2351-450a-b99b-2f454177b791
