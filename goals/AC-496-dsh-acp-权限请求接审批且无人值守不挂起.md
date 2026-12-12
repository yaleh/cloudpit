---
id: AC-496
title: DSH ACP 权限请求接审批且无人值守不挂起
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-permission-bridge.test.ts
expect: session/request_permission 的 allow-once 与 reject-once optionId
  逐字回送；allow 使工具真实执行，reject 使工具不执行并产生可区分的错误 tool result，同时保留正文；无人值守、无 writer
  和超时路径均在 5 秒内 fail closed reject、清空 pending 并保持 ACP 进程可继续下一轮；initialize 不声明
  terminal/fs 委托；审计事件不泄露 secret；allow_always 或永久白名单不被宣称已支持。
origin: 2026-12-10 本会话基于 @deepseek-ai/dsh-acp/src/index.ts 的 approval/request
  映射与 Cloudpit agy approval broker 接缝核对；证据将写入
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:16.904Z
statusLog:
  - at: 2026-12-10T08:35:16.904Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T11:35:56.683Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:16.904Z
---
