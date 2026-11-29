---
id: AC-472
title: Goal branch 路由探针：任务 merge target 为 goal/GOAL-057，探针落在该分支而非 develop
status: active
kind: criterion
goal: GOAL-057
criterion: node -e 'const fs=require("fs");const
  f="docs/evidence/goal-branch-routing-probe.md";let
  t="";try{t=fs.readFileSync(f,"utf8")}catch(e){console.error("missing
  "+f);process.exit(1)}if(!/^mergeTarget=goal\/GOAL-057$/m.test(t)){console.error("missing
  mergeTarget=goal/GOAL-057 in "+f);process.exit(1)}'
expect: 在 goal/GOAL-057 分支上读取 docs/evidence/goal-branch-routing-probe.md，要求含一行
  `mergeTarget=goal/GOAL-057`；文件缺失或不匹配时打印具体原因并非零退出。探针任务自身还须在运行中读取主检出
  .quay/worker-round.jsonl，证明本任务的 merge_targets 就是 goal/GOAL-057，并用 git 证明证据提交是
  goal/GOAL-057 的祖先且不是 develop 的祖先。红先行：证据文件尚不存在，当前必红。
origin: 人 yale 2026-11-29：goal branch 已创建；先用不产生业务代码的路由探针确认 merge
  target，再激活实现任务。判据用零副作用读取，失败必须带原因；更强检查由探针任务承担。
activatedAt: 2026-11-29T15:08:23.595Z
statusLog:
  - at: 2026-11-29T15:08:23.595Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:08:23.595Z
---
