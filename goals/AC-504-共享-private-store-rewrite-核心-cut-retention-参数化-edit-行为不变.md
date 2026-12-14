---
id: AC-504
title: 共享 private-store rewrite 核心（cut/retention 参数化，edit 行为不变）
status: achieved
kind: criterion
goal: GOAL-062
criterion: "bash -c
  'f=server/modules/providers/tests/agy-private-store-rewrite-core.test.ts; test
  -f \"$f\" || { echo \"missing test: $f\" >&2; exit 1; }; exec npx tsx
  --tsconfig server/tsconfig.json --test \"$f\"'"
expect: 共享 rewrite 核心暴露 replace-user-step/in-place 与 keep-through-turn/branch
  两种切法；edit 路径在既有 direct-edit fixture 上产生字节级一致的
  full/compact/chunks/SQLite/summary/FTS 输出；专用 core 测试只在共享 API 与行为保持断言全部通过时 exit
  0。
origin: 用户确认 fork 与 edit-and-resend 共用 private-store rewrite 核心；本 AC
  只做行为保持的重构与专用测试，不改产品行为。
activatedAt: 2026-12-14T07:25:16.384Z
statusLog:
  - at: 2026-12-14T07:25:16.384Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T07:56:47.542Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T07:25:16.384Z
---
