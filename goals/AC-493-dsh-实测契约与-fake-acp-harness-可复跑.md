---
id: AC-493
title: DSH 实测契约与 fake ACP harness 可复跑
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-contract.test.ts
expect: "@deepseek-ai/dsh@0.2.2-rc.5 的 ACP
  initialize、session/new、session/list、session/resume、session/close、session/set_\
  config_option、session/prompt、session/update、session/request_permission 与
  session/cancel notification 契约均有脱敏 fixture 和 fake harness；exact pin 非
  0.2.2-rc.5 fail closed；compression:none 产出 .jsonl 而非 .jsonl.zstd；一个 ACP
  进程可复现两个 session 的多路复用；fixture 不含 secrets、hostname 或账号身份。"
origin: 2026-12-10 本会话基于 @deepseek-ai/dsh@0.2.2-rc.5 的 ACP 源码、README、--profile
  acp --dump-config 与隔离探针核对；证据将写入 docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:14.097Z
statusLog:
  - at: 2026-12-10T08:35:14.097Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T09:20:16.697Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:14.097Z
---
