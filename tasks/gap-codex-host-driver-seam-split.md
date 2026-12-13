---
id: gap-codex-host-driver-seam-split
title: P1 CodexHostDriver 接缝拆分：fan-out 146 / 23 方法 → 明确
  transport/session/approval/queue 协作者
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh server class graph shows `CodexHostDriver` as the largest orchestration hub: **fan-out 146**, **23 methods**, 919 LOC in `codex-host-driver.provider.ts`. The same pattern repeats across Codebuddy (145/12), Agy (129/12), Dsh (124/12), and Claude resident (99/8), but this task uses Codex as the pilot.

The goal is not “split by LOC”; it is to introduce stable seams along the axes that actually change: transport/app-server call, resident session/state, approval broker, resident queue, and lifecycle/steering. `CodexHostDriver` should remain the facade; the extracted collaborators own one responsibility each.

**Non-goals**: no protocol/behavior change; no provider descriptor redesign; no other host driver split in this task; no threshold change.

## Plan

1. Freeze the baseline: `CodexHostDriver` fan-out 146, methods 23, LOC 919; record provider contract tests.
2. Identify seams from existing methods and tests: transport, session state, approval broker, resident queue, lifecycle/steer.
3. Extract one seam at a time into a collaborator with an explicit typed contract; keep `CodexHostDriver` as facade.
4. Re-run Codex host/provider contract tests after each extraction; no behavior change.
5. Re-run archguard class graph and cycles; record before/after fan-out, method count, LOC.
6. Record anti-drift and typecheck.

## AC

- [ ] AC1 **接缝拆分**：至少抽出 transport、session/state、approval、queue、lifecycle/steer 中的 3 个明确协作者；`CodexHostDriver` 通过构造注入/组合使用它们；贴新文件、导出类型与调用点。
- [ ] AC2 **耦合读数下降**：archguard 读数显示 `CodexHostDriver` 的 fan-out 从 **146** 下降、方法数从 **23** 下降；贴 before/after 与文件 LOC；不以“文件变多”代替接缝。
- [ ] AC3 **provider contract 全绿**：Codex host driver/provider contract 测试 exit 0；贴命令、tests/pass/fail；`npm run typecheck` exit 0。
- [ ] AC4 **无新增环**：server scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与拆分前基线对比，不能新增环。
- [ ] AC5 **行为不变**：现有 Codex 协议/队列/审批/steer 测试全绿；无 wire 格式、错误码、事件顺序变化；贴相关测试清单。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-codex-host-driver-seam-split --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。

## DoD

真实拆分 Codex host driver 并验证：

(a) 抽出的协作者、职责与 typed contract；
(b) `CodexHostDriver` before/after fan-out、方法数、LOC；
(c) Codex/provider contract 测试与 typecheck 的 tests/pass/fail；
(d) cycle 检测 `cycles=[]` / `maxScc=1`；
(e) 行为不变证据（测试清单、协议/事件顺序）；
(f) anti-drift 与阈值未改；
(g) 若无法下降，记录剩余耦合点与 follow-up，不得用“函数多”通过。

## Touches

- server/modules/providers/list/codex/host/codex-host-driver.provider.ts
- server/modules/providers/list/codex/host/codex-host-driver.contract.ts
- server/modules/providers/list/codex/host/codex-resident-queue.ts
- server/modules/providers/list/codex/host/codex-approval-broker.ts
- server/modules/providers/list/codex/host/codex-resident-input.ts
- server/modules/providers/list/codex/host/codex-resident-steer.ts
- server/modules/providers/list/codex/host/index.ts
- server/modules/providers/tests/codex-host-driver-persistent.test.ts
- server/modules/providers/tests/codex-host-driver-queue.test.ts
- server/modules/providers/tests/codex-resident-approvals.test.ts
- server/modules/providers/tests/codex-host-driver-steer.test.ts
- tasks/gap-codex-host-driver-seam-split.md