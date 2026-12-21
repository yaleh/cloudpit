---
id: AC-560
title: legacy JWT 仅逃生开关可用
status: achieved
kind: criterion
goal: GOAL-070
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-legacy-auth-escape-only.test.ts
expect: 多用户：POST /api/auth/register|login|refresh =
  404；SHARED_INSTANCE=0：register/login = 200，且 /api/shared-instance/* = 404。
origin: GOAL-070 退出条件 7；T4（测试文件由任务创建）。
activatedAt: 2026-12-21T08:44:47.232Z
statusLog:
  - at: 2026-12-21T08:44:47.232Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-21T13:49:40.775Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-21T08:44:47.232Z
---
