---
id: gap-routine-architecture-analysis-dup-host-live-resolution
title: "architecture-analysis: archguard group b3d585c4 (183 tokens / 14 lines
  at HEAD): liveHostFor is identical in both resident host drivers — own-host
  served-by check, closedHostIds/st"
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
archguard group b3d585c4 (183 tokens / 14 lines at HEAD): liveHostFor is identical in both resident host drivers — own-host served-by check, closedHostIds/state guard, then hostPort snapshot binding scan — with only the local variable name differing.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796730921253` · ts `2026-12-08T11:55:21.253Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`liveHostFor`
- 涉及文件：
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:752`
- `server/modules/providers/list/codex/host/codex-host-driver.provider.ts:757`
- kind：`duplication`
- verdict：`confirmed`

## Requested action
Extract own-host/hostPort resolution into a shared host-resolution helper under server/modules/providers/shared and call it from both drivers; AC: single implementation and both providers' resident run/host tests green.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-08T11:55:21.253Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `dup-host-live-resolution`（routine `architecture-analysis`，runId `architecture-analysis-1796730921253`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Evidence
- 复核：两处 `liveHostFor` 正文逐字相同（仅为局部变量名 `ownServes` / `ownServesSession` 不同），archguard 的 duplication verdict `confirmed` 成立。
- 处置（修掉，单一实现）：新增 `server/modules/providers/shared/base/live-host-resolution.ts`，导出 `resolveLiveHostFor(input)`；两驱动各留一个 8 行适配器转发 `own` / `closedHostIds` / `sessions` / `hostPort`。`grep -rn "ownServes" server/` 仅命中 helper 自身；`grep -rn "resolveLiveHostFor" server/` = 1 个定义 + 2 个调用点（agy:754、codex:759）。
- 落点说明：helper 放在既有的 `server/modules/providers/shared/base`（manifest 已登记目录）而非 `shared/` 根 —— 后者会成为未登记目录节点，被 AC-394 目录叶子规则拒绝（新目录不得有来自其它 `server/modules/**` 目录的入边；两驱动正是入边）。
- 行为等价 + 双 provider 测试实跑：`agy-resident-acp`、`agy-resident-default-lifecycle`、`agy-resident-only`、`codex-host-driver-multihost`、`codex-host-driver-persistent`、`codex-host-driver-queue` → tests 39 / pass 39 / fail 0。
- 结构判据实跑：`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` → tests 20 / pass 20 / fail 0；`tsc --noEmit -p server/tsconfig.json` 绿。

## Dark axis (ADR-007)
- L_D phase-declare --ld-reading (develop...HEAD numstat): docLines=0 codeLines=85 ratio=0.000 verdict=PASS

## Touches
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`
- `server/modules/providers/list/codex/host/codex-host-driver.provider.ts`
- `server/modules/providers/shared/base/live-host-resolution.ts`
- `tasks/gap-routine-architecture-analysis-dup-host-live-resolution.md`

## Blocker

**2026-12-08T12:21:40.009Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=ff: fan-in-ff-merge:    M server/modules/providers/tests/agy-profile-load-fail-closed.test.ts
- run_id：wk-prod-anchor
- session_id：4d5249ff-2f8a-4f8a-b72d-c019e1e375b7
