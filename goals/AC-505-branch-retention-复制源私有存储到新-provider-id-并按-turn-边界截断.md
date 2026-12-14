---
id: AC-505
title: branch retention 复制源私有存储到新 provider id 并按 turn 边界截断
status: achieved
kind: criterion
goal: GOAL-062
criterion: "bash -c
  'f=server/modules/providers/tests/agy-private-store-fork.test.ts; test -f
  \"$f\" || { echo \"missing test: $f\" >&2; exit 1; }; exec npx tsx --tsconfig
  server/tsconfig.json --test \"$f\"'"
expect: 在 subagent/checkpoint 1.5.30 fixture 上，branch retention 把源私有存储复制到新的
  provider id，只删除 fork 轮之后的 tail，保留前缀 subagent/checkpoint 记录，源会话所有 sha 不变；target
  reload 后 tail 文本在 root/compact/chunks/SQLite/summary/FTS 中为 0，前缀文本存在。
origin: 用户补充 agy 重发在 subagent 历史下不可用；branch retention 必须复制完整私有存储到新 provider id 并在副本上截断。
activatedAt: 2026-12-14T07:25:22.683Z
statusLog:
  - at: 2026-12-14T07:25:22.683Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T08:19:38.428Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T07:25:22.683Z
---
