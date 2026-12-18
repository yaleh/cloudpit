---
id: AC-534
title: Writer 保留现有操作且不能管理账号
status: active
kind: criterion
goal: GOAL-067
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/auth/tests/shared-instance-writer.test.ts
expect: Writer 保留既有项目/会话/消息操作；不能创建、禁用、提权或吊销账号；Owner 专属操作返回拒绝。
origin: 用户明确要求 Writer 现有项目操作；MU-04..MU-09 的验收面。
activatedAt: 2026-12-18T00:05:39.770Z
statusLog:
  - at: 2026-12-18T00:05:39.770Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-18T00:05:39.770Z
---
