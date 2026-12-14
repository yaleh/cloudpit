---
id: AC-506
title: AgyForkProvider 与 anchor collector 接线新 app session（capability 仍 false）
status: achieved
kind: criterion
goal: GOAL-062
criterion: "bash -c 'f=server/modules/providers/tests/agy-fork-provider.test.ts;
  test -f \"$f\" || { echo \"missing test: $f\" >&2; exit 1; }; exec npx tsx
  --tsconfig server/tsconfig.json --test \"$f\"'"
expect: AgyProvider 暴露 IProviderFork；forkAnchorId 只盖在每轮最后一个 assistant
  文本行（running 扣最后一轮，中断轮无锚点）；sessionsService.forkSessionById 创建新 app 行并写入 target
  provider
  id、jsonl_path、forked_from_session_id、model/effort/permission/lifecycle/service_profile，不写
  session_edit_fork_sources，源行与源 sha 不变；capability 仍为 false。
origin: fork 是独立非破坏性动作；provider/anchor/app 行接线与 capability 时序由本 AC 承载。
activatedAt: 2026-12-14T07:25:29.122Z
statusLog:
  - at: 2026-12-14T07:25:29.122Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T08:47:37.933Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-14T07:25:29.122Z
---
