---
id: AC-481
title: agy 实测契约与 fake ACP harness 可复跑
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-contract.test.ts
expect: 测试从 fixture 读取 ACP
  initialize、session/new、session/prompt、session/update、session/request_permission
  与 headless init、step_update、result 的帧形状，断言字段齐全且 agy --version
  守卫可读；任一字段缺失或版本读取失败即红。
origin: 本会话 2026-12-07 实测；criterion 指向 M0 将创建的专用测试文件
activatedAt: 2026-12-07T15:37:19.696Z
statusLog:
  - at: 2026-12-07T15:37:19.696Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T15:52:53.184Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:19.695Z
timeoutMs: 180000
---
