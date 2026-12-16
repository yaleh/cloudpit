---
id: docs-readme-rebuild
title: 重建英文 README 为当前产品面并更新包元数据
status: ready
labels:
  - docs
  - feature
parent: null
children: []
extra: {}
depends_on:
  - docs-screenshot-capture
  - docs-index
  - docs-user-guide
  - docs-admin-reference
goal_ac: AC-527
---
## Proposal

README 当前是 fork diff 叙事：首段仍写 Claude Code/Cursor/Codex 三 CLI，自述 2,200 个非 merge 提交/930 个文件（实际自 fork 点 16,179/7,372），Features 缺 7 Provider、Cockpit、Quay、Architecture、Inference、Diagnostics。本任务把 README 重建为落地页：13 节结构、7 Provider 表、16 张相对路径截图、真实链接，并更新 package.json/index.html 元数据；历史 diff 叙事交给 CHANGELOG/Release。

## Plan

1. 读 `docs/README.md`、12 篇用户指南、8 篇运维/参考、T2 manifest，确定 README 的链接与截图落点。
2. 按 13 节写：Hero、Hero screenshot、为什么是 Cloudpit、Quick start、Supported agents、Feature tour、Workspace surfaces、Configuration & data、Security、Development、Releasing、FAQ、Relationship to upstream。
3. 7 Provider 表从 `server/modules/providers/provider.registry.ts` 实读；设置 tab/语言/工作区 tab 从代码实读。
4. 图片只用相对 `docs/screenshots/...`；Hero 用 light/dark `<picture>` + 手机一张；gallery 链到 `docs/user/screenshots.md`。
5. 更新 `package.json` description/keywords 与 `index.html` meta description；删除 `public/screenshots` 引用。
6. 实现 `scripts/docs-check.mjs --scope readme` 与 `scripts/docs/links.mjs`；跑检查并记录。

## AC

- [ ] AC1：`node scripts/docs-check.mjs --scope readme` 退出 0；7 Provider 全部出现；不含 `2,200 non-merge`、`930 changed files`、`Claude Code UI`、未授权 `siteboon`；无易漂移的提交/文件数字。
- [ ] AC2：README 13 节结构；图片只用相对 `docs/screenshots/...`，全部存在；所有相对链接可解析；不引用 `public/screenshots/`。
- [ ] AC3：`package.json` description/keywords 与 `index.html` meta description 更新；`npm pack --dry-run` 含 README.md。
- [ ] AC4：Supported agents 表与 registry 一致；Workspace surfaces 与 `WorkspaceTabs.tsx` 一致；设置 tab 数与 `src/modules/settings` 一致。
- [ ] AC5：`git diff --name-only` 只列 README.md、package.json、index.html、scripts/docs-check.mjs、scripts/docs/links.mjs、任务文件。

## DoD

- 在 GitHub 渲染语义下检查相对路径、锚点、表格、`<picture>`；npm 页面图片不可见按约定接受，alt 文本可独立读。
- README 不复制用户指南正文；每节一跳内到达目标页。
- Relationship to upstream 压缩到 3–5 句，不写会腐烂的提交数。

## Touches

- README.md
- package.json
- index.html
- scripts/docs-check.mjs (readme scope)
- scripts/docs/links.mjs (new)
- tasks/docs-readme-rebuild.md

## Notes

- 用户已确认相对路径只保证 GitHub；不写绝对 raw/jsDelivr URL。
- `main` 目前停在 fork 点 `fd424f3f`；GitHub 默认分支需另做 ops 决策（切 develop 或发布后 ff main），不在本任务改仓库设置。
- 16 张图必须由 T2 产出；本任务不新截、不合成。


2026-12-16 决定：每次发布后 ff main（不 merge、不 force），由 release-ff-main-after-publish 落地；上文“需另做 ops 决策”已关闭。README 仍只使用相对路径。