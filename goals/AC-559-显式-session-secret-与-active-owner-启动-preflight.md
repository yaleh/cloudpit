---
id: AC-559
title: 显式 session secret 与 active-Owner 启动 preflight
status: achieved
kind: criterion
goal: GOAL-070
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-boot-preflight.test.ts
expect: 缺失/空 SHARED_INSTANCE_SESSION_SECRET 或没有 active Owner 时启动非 0 退出、stderr 含
  provision 命令、端口不监听；显式 secret + provisioned Owner 时正常启动。
origin: GOAL-070 退出条件 7；T2/T3（测试文件由任务创建）。
activatedAt: 2026-12-21T08:41:02.300Z
statusLog:
  - at: 2026-12-21T08:41:02.300Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-21T10:46:49.222Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-21T08:41:02.299Z
---
