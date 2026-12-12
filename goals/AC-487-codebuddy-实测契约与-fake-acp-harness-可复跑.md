---
id: AC-487
title: codebuddy 实测契约与 fake ACP harness 可复跑
status: achieved
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-contract.test.ts
expect: 测试从 fixture 读取 initialize、session/new、session/prompt、session/update（10
  类，含 user_message_chunk 与 current_mode_update）、session/request_permission
  三选项、cancel 通知形态、未登录 -32000 的帧形状；fake codebuddy 在临时 PATH 下可被 spawn 且不读真实
  ~/.codebuddy；--version 守卫拒绝非 2.190.0；任一字段缺失、版本不符或未登录臂未被复现即红。
origin: 2026-12-10 本会话对 codebuddy 2.190.0 的实测；证据见
  docs/proposals/codebuddy-provider-integration.md §2/§8/§9.1；criterion 指向 M0
  将创建的专用测试文件
activatedAt: 2026-12-10T06:07:56.488Z
statusLog:
  - at: 2026-12-10T06:07:56.488Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T06:30:34.553Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T06:07:56.488Z
timeoutMs: 180000
---
