---
id: AC-486
title: agy per-run 兜底与前端/棘轮收尾
status: superseded
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-perrun-frontend.test.ts
expect: headless stream-json 的 event=user 多轮输入可解析并落为同一 conversation；provider
  descriptor、logo、12 个语言包与 API 文档齐全；capability 表与架构基线同步更新；typecheck 与全量 suite
  绿，任一缺项即红。
origin: 本会话 2026-12-07 实测；criterion 指向 M5 将创建的专用测试文件。2026-12-09
  supersede：2026-12-08 的人裁定 A（任务 gap-agy-a-decision-resident-only）把 agy 彻底改为
  resident-only，移除了 per-run headless runtime 与只服务 per-run 的测试，其中包括判据文件
  server/modules/providers/tests/agy-perrun-frontend.test.ts（删除提交
  5340060c4）。per-run headless 兜底已按 A 裁定移除，不再属于仓库意图；criterion 逐字保留以追溯历史，expect
  其余各句仍由
  agy-contract.test.ts、agy-resident-only-frontend.test.ts、agy-resident-only.test.ts、agy-resident-default-lifecycle.test.ts
  与 agy-custom-endpoint.test.ts 守护。
activatedAt: 2026-12-07T15:37:35.795Z
statusLog:
  - at: 2026-12-07T15:37:35.795Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T18:16:45.561Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
  - at: 2026-12-09T00:29:04.120Z
    from: achieved
    to: superseded
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:35.795Z
timeoutMs: 300000
---
