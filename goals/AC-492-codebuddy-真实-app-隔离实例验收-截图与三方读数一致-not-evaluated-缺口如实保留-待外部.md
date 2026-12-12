---
id: AC-492
title: codebuddy 真实 app 隔离实例验收（截图与三方读数一致）+ not-evaluated 缺口如实保留（待外部）
status: achieved
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-real-app-acceptance.test.ts
expect: 隔离数据根与非生产端口下跑真实前后端：配好 codebuddy、建会话并核对 app/native id 与 lifecycle、跑一轮含
  Bash 工具加权限 allow、跑一轮 reject 看 UI 区分被拒与被取消、session/load 恢复历史与下一轮、刷新后设置与模型仍在；截图存
  tmp/ 且数据库与转写读数三方一致。同时断言 supportsFiles、supportsEffort、allow_always 的会话级白名单效果仍标
  not-evaluated 而非写成已支持。该判据需要已登录的真实 codebuddy，本会话无法完成（待外部）
origin: 2026-12-10 本会话实测；证据见 docs/proposals/codebuddy-provider-integration.md
  §9.2/§9.3 与 AGENTS.md 的 UI 验证条款；criterion 指向 M5 将创建的专用测试文件
activatedAt: 2026-12-10T06:08:06.543Z
statusLog:
  - at: 2026-12-10T06:08:06.543Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T10:58:03.487Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T06:08:06.542Z
timeoutMs: 600000
---
