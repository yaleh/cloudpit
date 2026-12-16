---
id: AC-527
title: README 重建为当前产品面且相对链接全绿
status: achieved
kind: criterion
goal: GOAL-065
criterion: node -e "const fs=require('fs');const
  s=fs.readFileSync('README.md','utf8');const
  prov=['claude','codex','cursor','opencode','codebuddy','dsh','agy'];const
  miss=prov.filter(p=>!new
  RegExp('\\\\b'+p+'\\\\b','i').test(s));if(miss.length)throw new Error('missing
  providers '+miss.join(','));const stale=['2,200 non-merge','930 changed
  files','Claude Code UI'];for(const x of stale)if(s.includes(x))throw new
  Error('stale '+x);if(/public\/screenshots\//.test(s))throw new Error('old
  screenshot path');const
  imgs=[...s.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m=>m[1]).filter(x=>!x.startsWith('http'));const
  bad=imgs.filter(p=>!fs.existsSync(p));if(bad.length)throw new Error('missing
  images '+bad.join(','))"
expect: exit 0：README 出现 7 个
  Provider（claude/codex/cursor/opencode/codebuddy/dsh/agy）；不含 2,200
  non-merge、930 changed files、Claude Code UI；不引用 public/screenshots；所有相对图片存在；T6
  另以 `node scripts/docs-check.mjs --scope readme` 验证相对链接、13 节结构与
  package.json/index.html 元数据。
origin: README 当前是 fork diff 叙事：首段仍写三 CLI，自述 2,200 提交/930 文件（实际自 fork 点
  16,179/7,372），Features 缺 7 Provider 与
  Cockpit/Quay/Architecture/Inference/Diagnostics。用户选择相对图片路径、只保证 GitHub，因此 AC
  以相对路径全存在为准。
activatedAt: 2026-12-16T08:16:48.763Z
statusLog:
  - at: 2026-12-16T08:16:48.763Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-16T13:22:17.025Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: criterion pass"
fidelity:
  verdict: not-evaluated
  reason: no judge configured
  at: 2026-12-16T08:16:48.763Z
---
