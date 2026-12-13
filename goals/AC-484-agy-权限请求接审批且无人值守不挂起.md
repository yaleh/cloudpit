---
id: AC-484
title: agy 权限请求接审批且无人值守不挂起
status: achieved
kind: criterion
goal: GOAL-058
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/agy-permission-bridge.test.ts
expect: session/request_permission 的 allow 与 deny 选项映射到本项目审批请求；allow
  后工具真实执行、deny 后不执行；无浏览器连接且无用户轮时自动拒绝并结束该轮，不留下挂起请求。
origin: 本会话 2026-12-07 实测；criterion 指向 M3 将创建的专用测试文件
activatedAt: 2026-12-07T15:37:28.884Z
statusLog:
  - at: 2026-12-07T15:37:28.884Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-07T17:27:15.830Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-07T15:37:28.884Z
timeoutMs: 180000
---
