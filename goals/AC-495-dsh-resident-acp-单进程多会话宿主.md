---
id: AC-495
title: DSH resident ACP 单进程多会话宿主
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-resident-acp.test.ts
expect: 每个 Cloudpit 用户由一个 exact-pinned dsh --profile acp 进程承载多个 Cloudpit
  session；两个 session 同 pid 且消息隔离，单 session 连续两轮、同 cwd resume、不同 cwd fail
  closed、并发第二 prompt 明确 busy；model 与 reasoning_effort 可通过
  session/set_config_option 生效；session/cancel 以无 id notification 发送；close
  后进程组在有界时间内无残留。
origin: 2026-12-10 本会话基于 DSH ACP one-connection multi-session 契约与 Cloudpit agy
  resident host driver/session-host-manager 接缝核对；证据将写入
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:16.056Z
statusLog:
  - at: 2026-12-10T08:35:16.056Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T11:19:27.281Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:16.056Z
---
