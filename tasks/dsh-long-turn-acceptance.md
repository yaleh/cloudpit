---
id: dsh-long-turn-acceptance
title: DSH 真实长回合验收：>120s 有进展不被杀、静默被杀、下一轮正常
status: ready
labels:
  - gap
  - acceptance
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

现有 DSH 验收（AC-493~499）把真实 `session/prompt`、并发 busy、跨重启、权限弹出列为 not-evaluated 或用短回合覆盖，没有一条覆盖「>120s 且带工具调用」的真实长回合——正是 12:25 事故的场景。codebuddy 已有等价 DoD（`tasks/codebuddy-request-ceiling-and-busy.md` Evidence：wallMs=105225、updateFrames=724、idle 可见错误、进程存活）。

## AC

- [ ] 以 `codebuddy-request-ceiling.test.ts` 为模板给 DSH 补 fake 臂：progress 永生、idle 超时、控制请求短上限、busy、abort、负控制。
- [ ] 真实 app 臂：构造一个 >120s 的多工具回合（含 web/bash/wait），断言无 120s 超时错误、最终 end_turn 可见、进程存活。
- [ ] 静默臂：回合静默超过 idle 上限，可见带 code 的 error/complete，host pid 存活且下一轮成功。
- [ ] busy 臂：第一轮未结束时发第二条，不标为已发送、消息内容可重发，agent 侧只收到一次 prompt。
- [ ] typecheck / 定向测试 / architecture-ratchet / server-import-cycle-budget 全绿。

## DoD

贴真实 ACP NDJSON、WS 帧、server.log、页面截图与 `docs/evidence/dsh-long-turn-acceptance/`；仅 fake 绿不算达成。

## Touches

- tasks/dsh-long-turn-acceptance.md
- docs/proposals/dsh-provider-integration.md
- server/modules/providers/tests/dsh-real-app-acceptance.test.ts
