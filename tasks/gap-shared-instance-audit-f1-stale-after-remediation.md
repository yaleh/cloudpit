---
id: gap-shared-instance-audit-f1-stale-after-remediation
title: Shared-instance audit F1 stays RED after its remediation task lands
  (fixed-vs-filed state not derived from source)
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
parent: null
children: []
extra: {}
depends_on:
  - MU-11
  - gap-shared-instance-ws-gate-production-wiring
goal_ac: AC-539
---
## Proposal

MU-11 的独立审计 `scripts/shared-instance/security-audit.mjs` 把 F1（生产组合根未接 WS gate）记录为 **filed finding**，其 `verifyFindingTask` 要求 finding task 文件存在且 **status 不是 done**。F1 的修复任务 `gap-shared-instance-ws-gate-production-wiring` 已 done 并落地 develop（`9658aa188 fix(security): wire the shared-instance WebSocket gate into the production composition`），`server/websocket-wiring.ts` 现在真实装配 `createWsGate` / `authorizeSharedInstance`（6 处生产引用）。于是审计在 post-fix 树上反而判红：

- `node scripts/shared-instance/security-audit.mjs --check --no-dynamic` → `security-audit: finding F1: finding task is already done: gap-shared-instance-ws-gate-production-wiring`，exit 1（2026-12-19 在 develop `c5cf1f8d2` 实测）。
- 同一树的 `git grep -nE 'authorizeSharedInstance|createWsGate' -- server/websocket-wiring.ts server/index.ts` → 6 行命中，`ws-gate-wiring` 静态门读数为 `6 production reference(s)`。
- `scripts/shared-instance/tests/security-audit.test.mjs` 仍 6/6 pass，因为它只用临时 tasks-dir 的 `status: todo` fixture，掩盖了真实 store 里 done 的 drift。

缺口任务自己的 AC7 写明“F1 可在审计中翻为 fixed / MU-11 审计复跑读数从 F1 变为无旁路”，但 `scripts/shared-instance/security-audit.mjs` 不在该任务的 `## Touches` 内；MU-11 也在机械 fan-in 中落地。结果：审计的 finding 状态是**硬编码的 filed**，没有跟随实时源码读数，修复落地后它永远红。这是审计工具的状态机缺口，不是新旁路；但按 MU-11 Plan 4“必修项转任务，不得以已知关闭”，必须立案修复，不能把红当已知。

修复方向：让审计从**实时源码读数**决定 F1 是 `fixed` 还是 `filed`，并让 WS / 依赖 WS 的 process 入口分类使用同一读数（单一真相），这样“修复落地”与“旁路复现”两个方向都能被审计真实判出。

## Plan

1. 在 `security-audit.mjs` 中把 WS 接线检测（对 `server/websocket-wiring.ts` + `server/index.ts` 执行 `authorizeSharedInstance|createWsGate` grep）提成一个可复用的读数函数/值，供三处共用：`ws-gate-wiring` 静态门、入口分类、F1 finding 状态。
2. FINDINGS[F1] 的期望状态改为由读数派生：接线存在 ⇒ `status: fixed`，校验 finding task 为 `done`；接线缺失 ⇒ `status: filed`，校验 task 存在且非 done（保留现有 fail-closed 语义）。接线存在但 task 非 done、或接线缺失但 task 已 done，都判红（drift 检测）。
3. `classifyEntry` 的 `ws` 分支与 `PROCESS_ENTRIES` 中 3 个依赖 WS 接线的条目（`implicit:chat-send`、`implicit:unattended-run`、`port-forward:plugin-ws`）按同一读数给 `enforced` / `bypass-filed`，不再硬编码 `bypass-filed`。post-fix 读数应为 `bypass-filed=0`、`enforced=82`。
4. 更新 `scripts/shared-instance/tests/security-audit.test.mjs`：fixed 臂的 fixture 写成 `status: done`；保留并新增负控——finding task 缺失、fixed 臂但 task 未 done、filed 臂但 task 已 done 都必须判红。
5. `--write-doc` 重新生成 `docs/security/shared-instance-audit.md`，报告记录 F1 `fixed`、`bypass-filed=0`，且仍无 secret。

## Acceptance Criteria

- [x] `node scripts/shared-instance/security-audit.mjs --check --no-dynamic` 在 post-fix develop 树上退出 0，输出含 `bypass-filed=0` 与 `findings=1 fixed`。
- [x] 同一命令 `--json` 读数：F1 的 `status` 为 `fixed` 且 `ok=true`；23 个 `ws` 入口与 3 个依赖 WS 的 process 入口 `conclusion` 均为 `enforced`。
- [x] 负控仍然可红（fixture tasks-dir）：把 F1 的 task 置为非 done 时 `--check` 以 `finding F1` 退出 1；tasks-dir 缺失该 task 时退出 1；`ws-gate-wiring` 在源码无命中时判红。
- [x] `node --test scripts/shared-instance/tests/security-audit.test.mjs` 退出 0，且测试覆盖 fixed-臂与上述三条负控。
- [x] `node scripts/shared-instance/security-audit.mjs --write-doc docs/security/shared-instance-audit.md` 退出 0，报告含 F1 `fixed` 且不触发 secret-scan 红。

## DoD

在 develop 的 post-fix 树上，独立审计复跑 exit 0 并把 F1 读成 `fixed`；若 WS 接线被移除、或 finding task 被重开/未 done，审计分别判红（两个方向都 fail-closed）；报告与负控可复跑，不把已修复的旁路当作永久红，也不把已复现的旁路当作已修复。

## Touches

- scripts/shared-instance/security-audit.mjs
- scripts/shared-instance/tests/security-audit.test.mjs
- docs/security/shared-instance-audit.md
- tasks/gap-shared-instance-audit-f1-stale-after-remediation.md

## ADR-007 暗轴记录

- L_G server-import-cycle-budget: sccs=0
- L_D architecture-ratchet: lineBudget=312747
