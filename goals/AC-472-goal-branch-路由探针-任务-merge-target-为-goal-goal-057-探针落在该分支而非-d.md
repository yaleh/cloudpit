---
id: AC-472
title: Goal branch 路由探针：任务 merge target 为 goal/GOAL-057，探针落在该分支而非 develop
status: achieved
kind: criterion
goal: GOAL-057
criterion: node -e 'const fs=require("fs");const
  f="docs/evidence/goal-branch-routing-probe.md";let
  t="";try{t=fs.readFileSync(f,"utf8")}catch(e){console.error("missing
  "+f);process.exit(1)}if(!/^-
  mergeTarget=goal\/GOAL-057$/m.test(t)){console.error("missing bullet
  mergeTarget=goal/GOAL-057 in "+f);process.exit(1)}'
expect: 在 goal/GOAL-057 的 goal worktree 读取
  docs/evidence/goal-branch-routing-probe.md，要求恰有一行 `-
  mergeTarget=goal/GOAL-057`（Markdown
  列表形式，与探针任务实际写入的证据一致）；文件缺失或不匹配时打印具体原因并非零退出。探针任务已实测：merge_targets=goal/GOAL-057（round
  85），落地提交 3d6b6714 仅由 goal/GOAL-057 包含，不是 develop 的祖先。
origin: 人 yale 2026-11-29：探针已落地在 goal/GOAL-057；判据改为精确匹配证据文件的实际 Markdown 行格式，仍要求
  mergeTarget=goal/GOAL-057。
activatedAt: 2026-11-29T15:08:23.595Z
statusLog:
  - at: 2026-11-29T15:08:23.595Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-11-29T15:39:50.810Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-11-29T15:08:23.595Z
---
