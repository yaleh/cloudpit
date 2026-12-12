---
id: dsh-acp-shared-connection-base
title: 把 DshAcpHost 迁入 agy/codebuddy 共享 ACP connection base
status: ready
labels:
  - gap
  - architecture
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`tasks/gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`（done）的 requested action 明确要求「Scope the extract to the three learners (agy, codebuddy, dsh)」，但实际只抽了 agy/codebuddy。DSH 仍是手写 `server/modules/providers/list/dsh/acp/host.ts`，于是 watchdog、late-reply、cancel gate 三个已验证的修复都要重新移植一遍——本次 120s 超时就是后果。

## AC

- [ ] `DshAcpHost` 的 envelope（spawn、process group、NDJSON 成帧、请求关联、server request 应答、退出/关闭）改由 shared base 提供；DSH 特有行为（exact pin、`compression:none` patch、per-host credentials、`session/cancel` notification、方法白名单）保留在 seam 上。
- [ ] 迁移后 `dsh-progress-aware-prompt-ceiling` / `dsh-timeout-cancel-and-late-reply` / `dsh-timeout-cancelling-gate` 的测试全绿。
- [ ] `npm run typecheck` 与 `architecture-ratchet` / `server-import-cycle-budget` 全绿，basline 变更有记录。
- [ ] 负控制：回退到手写 host 时，至少一条共享行为断言必须红。

## DoD

贴迁移前后 clone-group 读数（agy/codebuddy/dsh 三方）、typecheck 与门读数；真实 app 跑一轮 DSH 对话无回归。

## Touches

- tasks/dsh-acp-shared-connection-base.md
- server/modules/providers/list/dsh/acp/host.ts
- server/modules/providers/shared/base/acp-connection.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
