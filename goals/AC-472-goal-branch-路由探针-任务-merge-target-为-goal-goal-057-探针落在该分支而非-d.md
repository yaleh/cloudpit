---
id: AC-472
title: Goal branch 路由探针：任务 merge target 为 goal/GOAL-057，探针落在该分支而非 develop
status: draft
kind: criterion
goal: GOAL-057
criterion: node scripts/verify-goal-branch-routing.mjs --goal GOAL-057 --task
  gap-goal-branch-routing-probe --require-landed
expect: 在 goal/GOAL-057 分支上执行。读数：(a) 脚本读取主检出 .quay/worker-round.jsonl 中该任务最近一次
  dispatch 的 merge_targets，值为 goal/GOAL-057；(b)
  docs/evidence/goal-branch-routing-probe.md 的 mergeTarget 行与之一致，并记录任务
  id、轮次与观察时间；(c) 用 git 证明该证据提交是 goal/GOAL-057 的祖先，且不是 develop 的祖先；(d)
  任一条件不满足时脚本非零退出并打印具体原因；(e) 脚本自身有单测覆盖匹配、不匹配、证据缺失三种情况。红先行：脚本与证据文件尚不存在，当前必红。
origin: 人 yale 2026-11-29 指令：讨论功能 goal 激活前，先用一个不产生业务代码的探针任务验证 task → goal_ac →
  AC → GOAL 的 merge target 指向 goal/GOAL-057，而不是回退到 develop。
---
