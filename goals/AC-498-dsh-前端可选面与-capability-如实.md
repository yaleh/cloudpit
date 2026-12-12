---
id: AC-498
title: DSH 前端可选面与 capability 如实
status: achieved
kind: criterion
goal: GOAL-060
criterion: npx tsx --tsconfig server/tsconfig.json --test
  server/modules/providers/tests/dsh-frontend.test.ts
expect: dsh 的 provider union、registry、capability matrix、descriptor、logo、MCP
  表、permission preference、model picker 与全部 locale
  闭合集合一致；resident、multiplexedHost、abort、permission、effort 只在对应测试覆盖下为 true；custom
  models、files、fork、message editing、unsupported ACP surfaces 不出现于 UI；exact
  pin、12 个 locale、architecture/import-cycle/goal-exit ratchets 与 typecheck/lint
  全绿。
origin: 2026-12-10 本会话基于 Cloudpit provider integration guide、provider capability
  service、constants/logo registries 与 DSH ACP unsupported surface 文档核对；证据将写入
  docs/proposals/dsh-provider-integration.md。
activatedAt: 2026-12-10T08:35:18.580Z
statusLog:
  - at: 2026-12-10T08:35:18.580Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-10T12:15:06.637Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-10T08:35:18.580Z
---
