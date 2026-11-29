---
id: AC-479
title: 无回归门：goal 分支上 npm run typecheck 通过（完整 suite 由正常 fan-in 执行）
status: draft
kind: criterion
goal: GOAL-057
criterion: npm run typecheck
expect: 在 goal/GOAL-057 的判据 worktree 运行 `npm run typecheck`，exit
  0（tsconfig.json、server/tsconfig.json、scripts/tsconfig.json 三条 tsc）。这是退出条件 6
  的无回归承载者；完整 suite 由正常 fan-in 执行，不塞进本判据。红先行不适用：它是回归门，当前 develop 上应为绿；功能未落地由其他 AC
  保持红，goal 不会因此翻 achieved。
origin: 人 yale 2026-11-29：讨论功能 goal 的无回归门；把退出条件 6 绑定到一条可执行的 typecheck 判据。
---
