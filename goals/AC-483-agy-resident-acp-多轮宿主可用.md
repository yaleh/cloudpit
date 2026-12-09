---
id: AC-483
title: agy resident ACP 多轮宿主可用
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-resident-acp.test.ts
expect: fake ACP transport 下同一会话连续两轮成功且 sessionId 不变；session/cancel
  后进程仍存活并可继续下一轮；session/close 后无残留进程；resident capability 只在上述读数通过后声明，未测即 false。
origin: 本会话 2026-12-07 实测；criterion 指向 M2 将创建的专用测试文件
activatedAt: 2026-12-07T15:37:25.865Z
statusLog:
  - at: 2026-12-07T15:37:25.865Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T17:04:53.459Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:25.865Z
timeoutMs: 180000
---
