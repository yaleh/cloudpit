---
id: AC-479
title: 无回归门：goal 分支上 npm run typecheck 通过（完整 suite 由正常 fan-in 执行）
status: achieved
kind: criterion
goal: GOAL-057
criterion: npm run typecheck
expect: 在 goal/GOAL-057 的判据 worktree 运行 `npm run typecheck`，exit
  0（tsconfig.json、server/tsconfig.json、scripts/tsconfig.json 三条 tsc）。这是退出条件 6
  的无回归承载者；完整 suite 由正常 fan-in 执行，不塞进本判据。红先行不适用：它是回归门，当前 develop 上应为绿；功能未落地由其他 AC
  保持红，goal 不会因此翻 achieved。
origin: 人 yale 2026-11-29：激活无回归门；typecheck 当前应绿。
activatedAt: 2026-11-29T15:38:28.680Z
statusLog:
  - at: 2026-11-29T15:38:28.680Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-11-29T15:40:32.545Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:38:28.680Z
---
