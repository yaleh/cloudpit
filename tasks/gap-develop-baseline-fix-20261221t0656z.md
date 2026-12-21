---
id: gap-develop-baseline-fix-20261221t0656z
title: develop 基线连续 2 次非 clean（231 分钟，not-evaluated）—— 修基线，别让
  baseline-red-exempt 继续照常落地
status: ready
labels:
  - gap
  - priority:p1
parent: null
children: []
extra:
  kind: develop-red-priority
  develop: d4917484c1be585dcbb421a920a989470bc5e171
  nonCleanSince: 2026-12-21T06:56:20.000Z
  consecutiveNonClean: 2
  ageMinutes: 231
  state: not-evaluated
---
## Finding
develop 基线已经连续 **2** 次求值非 clean（起点 `2026-12-21T06:56:20.000Z`，年龄 231 分钟；state=not-evaluated (baseline-side-signatures-unevaluable: baseline-side signatures unevaluable: no-failure-signature-lines (rerun exit=1; log=fan-in-suite-gap-shared-instance-default-rollback-criterion~wk-prod-anchor~baseline-1797850074846-9b0425.log; tail: ... | test file not found: server/modules/auth/tests/shared-instance-default-rollback.test.ts | quay-rerun-failed: server/modules/auth/tests/shared-instance-default-rollback.test.ts exit=2))）。
阈值 `consecutiveNonClean >= 3` 或 `ageMinutes >= 60` 已越线（命中：ageMinutes）。
这份记录由 `worker-driver.ts --mechanical-fan-in` 在写入 `.quay/develop-red-set.json` 时机械产生 —— 同一个机制此前会在 develop 自己红着的时候**照常**以 baseline-red-exempt 落地其它任务，而没有任何优先修信号（`gap-develop-red-set-no-priority-signal` 的 4 小时窗口）。

当前记录的 develop 红文件（develop=d4917484c1be585dcbb421a920a989470bc5e171，evaluatedAt=2026-12-21T10:47:58.369Z）：
- (载体里没有已记录的红文件：本轮是 `not-evaluated`，基线评估本身没跑成)

## Requested action
修掉 develop 基线：要么让上面列出的红测试在 develop 上变绿（改代码 / 改成正确断言），要么修好基线评估本身（`not-evaluated` 的成因见上方）。修好之后的下一次真实求值会把 `.quay/develop-red-set.json` 写成`state: "clean"` 且 `consecutiveNonClean: 0`，本优先信号随之消失。
⛔ 不要为同一连续段再立第二条任务：载体在 `prioritySignal.taskId` 里记住这一条，重复的轮次只会写 `already-filed`。

## Touches
- tasks/gap-develop-baseline-fix-20261221t0656z.md
- scripts/quay-rerun-failed.sh
- server/shared/tests/quay-test-script.test.ts

## Acceptance Criteria
- [x] 基线 A/B 重跑遇到「任务侧新增、develop 基线树不存在」的具名测试文件时不再中止：`scripts/quay-rerun-failed.sh --worktree <develop基线树> server/modules/auth/tests/shared-instance-default-rollback.test.ts` 退出码 0（修复前退出 1，日志 `test file not found ... exit=2`；修复后 `... not present in worktree — skipped`），故 baseline 侧得到空失败署名集而非 `baseline-side-signatures-unevaluable`。
- [x] 调度器路由保持：存在文件仍走 positional server/client、`static/<stage>` 仍走静态阶段、缺失文件跳过、混合集只运行存在文件——`npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/quay-test-script.test.ts` 27/27 通过。
- [x] 本任务 scoped 自测（Touches 含测试文件 ⇒ suite-scope-check 规则 (a)）：`bash scripts/test.sh --for-task gap-develop-baseline-fix-20261221t0656z` 通过。
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## Definition of Done
- [ ] 真实落地：上述真实求值发生在本次修复合并进 develop 之后（基线重跑使用 develop 树的 `scripts/quay-rerun-failed.sh`），且本任务的优先信号随之消失（待外部）

## 验证记录
- ADR-007 暗轴：该轴仍暗,理由:本任务只修基线 A/B 重跑脚本对「被测树中缺失文件」的处理，不触碰 archguard 的 L_D/L_G 结构轴（无 goal_ac 绑定）。
- 根因：develop 求值 state=not-evaluated（baseline-side-signatures-unevaluable: no-failure-signature-lines）。任务 `gap-shared-instance-default-rollback-criterion` 引入的新测试 `server/modules/auth/tests/shared-instance-default-rollback.test.ts`（commit 6b2ce3ef5，仅存在于该任务分支，develop 上没有）被作为任务侧失败文件交给 baseline 重跑；`scripts/quay-rerun-failed.sh` 把它派发给 `scripts/test.sh`，后者以 `test file not found` 退出 2，整轮 baseline 重跑没有失败署名行 ⇒ not-evaluated。
- 修复：`scripts/quay-rerun-failed.sh` 对「被测树中不存在的具名 test/spec/e2e 文件」跳过（对该文件退出贡献 0，stderr 记录 `not present in worktree — skipped`）；存在文件照常派发。全部缺失时退出 0，驱动按空失败署名集判 develop 干净，并把任务侧红归为 must-fix（新文件永远不可能是 baseline-red）。
- A/B 复现（在 develop 树上用缺失文件跑调度器）：旧脚本退出 1（`test file not found ... exit=2`）；修复后退出 0（`... not present in worktree — skipped`）。
- 单元 pin：`server/shared/tests/quay-test-script.test.ts` 新增「缺失文件跳过、不调用任何 runner」与「混合集只运行存在文件」两例，既有 routing pin 改为先创建对应文件；文件全量 27/27 通过。