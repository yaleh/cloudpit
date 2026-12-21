---
id: AC-558
title: 默认翻转：unset/空/未知 ⇒ 多用户，0/false ⇒ 单用户逃生
status: active
kind: criterion
goal: GOAL-070
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-multiuser-default.test.ts
expect: 纯解析：{} / 空 / 未知 ⇒ enabled；0/false ⇒ disabled；1/true ⇒ enabled。子进程删除
  SHARED_INSTANCE、设置显式 secret 与 active Owner 后启动：/health 200、shared session
  401、shared login 200、POST /api/auth/register 404、owner 的
  /api/shared-instance/accounts 200。
origin: GOAL-070 退出条件 7；gap-shared-instance-multiuser-default-flip（红先行；测试文件由该任务创建）。
activatedAt: 2026-12-21T08:38:26.672Z
statusLog:
  - at: 2026-12-21T08:38:26.672Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-21T08:38:26.672Z
---
