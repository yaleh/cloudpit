---
id: dsh-timeout-cancel-and-late-reply
title: DSH 超时先发 session/cancel 并保留迟到 reply，禁止答案静默丢弃
status: ready
labels:
  - gap
  - defect
  - dsh
parent: null
children: []
extra: {}
---
## Proposal

`host.ts:504-511` 超时即 `pending.delete(id)` 并 reject；既不发 `session/cancel`，也没有 agy 的 `onLateReply` 机制。结果：12:27 客户端报超时后，agent 继续跑到 12:29 并把完整答案写进 journal，但迟到的 reply 在 `host.ts:644-648` 被当作 `reply for unknown id` 丢弃，用户永远看不到这份答案。

## AC

- [ ] prompt 超时（idle/ceiling 任一）时，driver 先发 id-less `session/cancel` notification，再 settle 本地 turn。
- [ ] ACP connection 保留已超时的 request id；迟到 reply 通过 `onLateReply` hook 可观测（结果或错误），不得静默丢弃。
- [ ] 迟到答案写回 UI（或至少给出「agent 已完成，点击查看」的可达入口）与 journal 一致；error/complete 帧语义不变。
- [ ] 进程存活；cancel 是 notification 形态，无 id、无响应帧。
- [ ] 负控制：删掉 late-reply 保留后，真实长回合的答案可观测断言必须红。

## DoD

隔离实例 + 真实 DSH：构造一个 >120s 的长回合，在客户端超时后等待 agent 自然结束，断言 UI 能看到最终答案或可达入口、journal 有对应 turn/end；贴 ACP 双向 NDJSON、WS 帧与截图。

## Touches

- tasks/dsh-timeout-cancel-and-late-reply.md
- server/modules/providers/list/dsh/acp/normalizer.ts
- server/modules/providers/list/dsh/acp/permission-bridge.ts
- server/modules/providers/tests/dsh-permission-bridge.test.ts
