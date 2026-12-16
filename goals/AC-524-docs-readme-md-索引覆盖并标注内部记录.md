---
id: AC-524
title: docs/README.md 索引覆盖并标注内部记录
status: achieved
kind: criterion
goal: GOAL-065
criterion: node -e "const fs=require('fs');const
  s=fs.readFileSync('docs/README.md','utf8');const
  need=['user','admin','reference','development','internal','architecture','proposals','plans','evidence','experiments','analysis'];const
  miss=need.filter(d=>!s.includes(d));if(miss.length)throw new Error('missing
  '+miss.join(','));if(!/internal/i.test(s))throw new Error('no internal
  label')"
expect: exit 0：docs/README.md 存在，列出 user/admin/reference/development/internal
  五组，并覆盖 docs 下
  architecture、proposals、plans、evidence、experiments、analysis；内部目录标注为 dated
  internal records，architecture 标注为稳定技术文档；git diff 不含这些内部目录的移动或删除；链接检查 0 死链。
origin: 用户选择纯 Markdown + docs/README.md 索引。docs/ 现有 161 个 Markdown、26
  MB，无入口；内部记录路径被任务 AC/DoD 与证据 JSON 引用，不能搬迁，只能在索引里标注。
activatedAt: 2026-12-16T08:16:14.687Z
statusLog:
  - at: 2026-12-16T08:16:14.687Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-16T08:23:15.139Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-16T08:16:14.687Z
---
