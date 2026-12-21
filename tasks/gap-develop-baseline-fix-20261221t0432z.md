---
id: gap-develop-baseline-fix-20261221t0432z
title: develop 基线连续 3 次非 clean（35 分钟，reds）—— 修基线，别让 baseline-red-exempt 继续照常落地
status: ready
labels:
  - gap
  - priority:p1
parent: null
children: []
extra:
  kind: develop-red-priority
  develop: bca49442b3720a17fc6b8d54234cfc98ee84557e
  nonCleanSince: 2026-12-21T04:32:32.791Z
  consecutiveNonClean: 3
  ageMinutes: 35
  state: reds
---
## Finding
develop 基线已经连续 **3** 次求值非 clean（起点 `2026-12-21T04:32:32.791Z`，年龄 35 分钟；state=reds）。
阈值 `consecutiveNonClean >= 3` 或 `ageMinutes >= 60` 已越线（命中：consecutiveNonClean）。
这份记录由 `worker-driver.ts --mechanical-fan-in` 在写入 `.quay/develop-red-set.json` 时机械产生 —— 同一个机制此前会在 develop 自己红着的时候**照常**以 baseline-red-exempt 落地其它任务，而没有任何优先修信号（`gap-develop-red-set-no-priority-signal` 的 4 小时窗口）。

当前记录的 develop 红文件（develop=bca49442b3720a17fc6b8d54234cfc98ee84557e，evaluatedAt=2026-12-21T05:07:35.984Z）：
- `server/modules/cli/tests/connector-cli.test.ts::` (files: server/modules/cli/tests/connector-cli.test.ts; firstSeen 2026-12-21T04:32:32.791Z)
- `server/shared/tests/architecture-ratchet-pin-freshness.test.ts::` (files: server/shared/tests/architecture-ratchet-pin-freshness.test.ts; firstSeen 2026-12-21T04:32:32.791Z)
- `server/shared/tests/architecture-ratchet.test.ts::` (files: server/shared/tests/architecture-ratchet.test.ts; firstSeen 2026-12-21T04:32:32.791Z)

## Requested action
修掉 develop 基线：要么让上面列出的红测试在 develop 上变绿（改代码 / 改成正确断言），要么修好基线评估本身（`not-evaluated` 的成因见上方）。修好之后的下一次真实求值会把 `.quay/develop-red-set.json` 写成`state: "clean"` 且 `consecutiveNonClean: 0`，本优先信号随之消失。
⛔ 不要为同一连续段再立第二条任务：载体在 `prioritySignal.taskId` 里记住这一条，重复的轮次只会写 `already-filed`。

## Touches
- tasks/gap-develop-baseline-fix-20261221t0432z.md
- server/modules/cli/tests/connector-cli.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/architecture-ratchet-pin-freshness.test.ts
- server/shared/tests/architecture-ratchet.test.ts

## Acceptance Criteria
- [x] `node --test <上面列出的红文件>` 在 develop 上全绿（待本任务）
- [ ] `.quay/develop-red-set.json` 的下一次真实求值写出 `state: "clean"` 且 `consecutiveNonClean: 0`（待外部）

## Definition of Done
- [ ] 真实落地：上面那次真实求值发生在修复提交之后，且本任务的优先信号不再越线（待外部）

## 验证记录
该轴仍暗,理由:本任务只重录 lineBudget 基线与 un-pin 版本断言，不涉及 archguard L_D/L_G 结构轴（无 goal_ac 绑定）。

- 三个红文件全绿（21/21）：`npx tsx --test --tsconfig server/tsconfig.json server/shared/tests/architecture-ratchet.test.ts server/shared/tests/architecture-ratchet-pin-freshness.test.ts server/modules/cli/tests/connector-cli.test.ts` → pass 21 / fail 0。
- 根因：v3.3.0 release prep 在 `redactDiagnosticsText` 加入 home 目录折叠（`server/modules/diagnostics/diagnostics.service.ts` 287→297）却未重录 lineBudget pin；connector-cli AC5 仍钉 `3.2.0`，而 `package.json` 已是 `3.3.0`。
- 修复：baseline 重录 312780→312790（RECORDED CHANGE 段记录 diagnostics +10 / CommandPalette -3 / Settings +3），connector 版本断言改为读 `package.json`（不再随 release 漂移）。
