---
id: AC-527
title: README 重建为当前产品面且相对链接全绿
status: draft
kind: criterion
goal: GOAL-065
criterion: node scripts/docs-check.mjs --scope readme
expect: exit 0：README 13 节结构；7 个
  Provider（claude/codex/cursor/opencode/codebuddy/dsh/agy）全部出现；不含 2,200
  non-merge、930 changed files、Claude Code UI、未授权 siteboon
  等旧叙事；无易漂移的提交/文件数字；图片只用相对 docs/screenshots/... 且全部存在；所有相对链接可解析；package.json
  description/keywords 与 index.html meta description 更新；npm pack --dry-run 含
  README.md 且不引用 public/screenshots。
origin: README 当前是 fork diff 叙事：首段仍写三 CLI，自述 2,200 提交/930 文件（实际自 fork 点
  16,179/7,372），Features 缺 7 Provider 与
  Cockpit/Quay/Architecture/Inference/Diagnostics。用户选择相对图片路径、只保证 GitHub，因此 AC
  以相对路径全存在为准。
---
