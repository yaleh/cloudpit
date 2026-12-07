---
id: AC-486
title: agy per-run 兜底与前端/棘轮收尾
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-perrun-frontend.test.ts
expect: headless stream-json 的 event=user 多轮输入可解析并落为同一 conversation；provider
  descriptor、logo、12 个语言包与 API 文档齐全；capability 表与架构基线同步更新；typecheck 与全量 suite
  绿，任一缺项即红。
origin: 本会话 2026-12-07 实测；criterion 指向 M5 将创建的专用测试文件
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
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:35.795Z
timeoutMs: 300000
---
