# Goal branch routing probe — evidence

- task: `gap-goal-branch-routing-probe`
- goal: `GOAL-057`
- goalAc: `AC-472`
- mergeTarget=goal/GOAL-057
- workerRound=85
- observedAt=2026-11-29T15:09:42.493Z
- driverRun: `wk-prod-anchor`
- observedBy: `scripts/verify-goal-branch-routing.mjs`

## What this proves

本任务不产生业务代码，只验证 `task → AC → GOAL` 链路确实把任务的 merge target 指向
`goal/GOAL-057`，而不是回退到 `develop`。两条独立观测必须一致：

1. 主检出 `.quay/worker-round.jsonl` 中最近一条包含本任务 `merge_targets` 的 round
   （round 85）记录的目标是 `goal/GOAL-057`；这是 driver 自己写下的路由意图。
2. 本文件的 `mergeTarget=goal/GOAL-057` 行；探针脚本读取它并要求与 round 记录一致。

`--require-landed` 还会用 git 证明引入本文件的提交是 `goal/GOAL-057` 的祖先、且不是
`develop` 的祖先。落地后重跑即可得到该归属读数。

## Commands

```bash
node --test scripts/verify-goal-branch-routing.test.mjs
node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --json
node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task gap-goal-branch-routing-probe --require-landed --json
```
