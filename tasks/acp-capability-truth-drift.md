---
id: acp-capability-truth-drift
title: ACP provider capability 与已达成 AC 漂移：dsh/agy 的 permissionRequests 与
  unattendedTurns
status: ready
labels:
  - gap
  - defect
  - capability
parent: null
children: []
extra: {}
---
## Proposal

`provider-capabilities.service.ts` 中多处声明停留在早期里程碑：

- `:478` dsh `supportsPermissionRequests:false`，注释称 bridge 是 M2b；但 `tasks/dsh-provider-m2b-permission-bridge.md` 与 `AC-496` 均已 achieved，M3 真实 app 实测 allow/reject 权限卡可用。agy 同类为 `true`（`:560`）。
- `:502` dsh `unattendedTurns:false // no approval bridge until M2b`，同样过期；`approval-bridge.ts` 已实现无人值守同步拒绝 + 通知。
- agy `:578` `unattendedTurns:false // unmeasured`，但 `AC-484`（agy 权限请求接审批且无人值守不挂起）已 achieved。

能力表是 UI 与测试的共同事实源，漂移会让已实现能力在前端不可达，也让「如实声明」失去意义。

## AC

- [ ] 上述三处声明与已达成 AC 对齐（dsh `supportsPermissionRequests:true`、`unattendedTurns:true`；agy `unattendedTurns` 按实测给予 true 或写明为何仍 false）。
- [ ] 增加一条机械守卫：capability 中标注「until M2/M3/M2b」的注释不得在对应 AC/goal 已 achieved 后仍保留 false，或至少在测试中列出例外与理由。
- [ ] 前端权限卡与无人值守行为在真实 app 上可复现；Claude/codex 无回归。
- [ ] 负控制：把任一声明改回原值后守卫断言必须红。

## DoD

贴真实 app 权限卡截图、无人值守拒绝读数，以及 capability 与 goal 状态对照表。

## Touches

- tasks/acp-capability-truth-drift.md
- server/modules/providers/services/provider-capabilities.service.ts
