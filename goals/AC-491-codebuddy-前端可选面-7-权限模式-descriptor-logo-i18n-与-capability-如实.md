---
id: AC-491
title: codebuddy 前端可选面：7 权限模式、descriptor、logo、i18n 与 capability 如实
status: achieved
kind: criterion
goal: GOAL-059
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/codebuddy-frontend.test.ts
expect: PROVIDER_ORDER 与 descriptor 出现 codebuddy 并可选中；picker 里 7 个权限模式可循环且默认
  default；supportsCustomModels:false 让模型库不显示添加自定义模型、supportsFiles:false
  让附件入口不出现、supportsSessionForking:false 让分叉对 codebuddy
  不出现；provider-capabilities.service.ts 的每个字段与 proposal §6 表逐字一致；12
  个语言包齐全且无缺键；任一字段与 §6 不一致（尤其把回显或 CLI 的 --fork-session 写成 true）即红。
origin: 2026-12-10 本会话实测能力矩阵；证据见
  docs/proposals/codebuddy-provider-integration.md §6/§7.2 步 4/8 与
  §7.4；criterion 指向 M4 将创建的专用测试文件
activatedAt: 2026-12-10T06:08:04.684Z
statusLog:
  - at: 2026-12-10T06:08:04.684Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T08:53:53.837Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T06:08:04.683Z
timeoutMs: 240000
---
