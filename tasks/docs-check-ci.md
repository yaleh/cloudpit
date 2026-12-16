---
id: docs-check-ci
title: docs:check 全量检查 + CI 工作流 + 发布钩子
status: ready
labels:
  - docs
  - feature
  - ci
parent: null
children: []
extra: {}
depends_on:
  - docs-demo-fixture
  - docs-screenshot-capture
  - docs-index
  - docs-user-guide
  - docs-admin-reference
  - docs-readme-rebuild
  - docs-i18n-sync-existing
  - docs-i18n-add-new
goal_ac: AC-530
---
## Proposal

没有机械检查，README 会在三周内再次腐烂——当前截图停在 2025-07/2026-03 就是证据。本任务把 T1–T8 的检查收口为一个可运行的 `npm run docs:check`：相对链接、图片/manifest、事实钉子（7 Provider、12 locale、版本）、翻译结构、截图新鲜度；再用 GitHub Actions 在触碰 README/docs/package.json 时运行，并把截图再生与发布后 ff main 写进发布检查单。

## Plan

1. 把已存在的 `scripts/docs-check.mjs` 收口为 CLI；按 260 行上限拆分 `scripts/docs/links.mjs`、`scripts/docs/images.mjs`、`scripts/docs/facts.mjs`、`scripts/docs/i18n.mjs`、`scripts/docs/selftest.mjs`。
2. 事实钉子：从 `server/modules/providers/provider.registry.ts` 静态读注册键（7），从 `src/modules/i18n/locales` 读 locale 数（12），从 `package.json` 读版本；禁止 `2,200 non-merge`、`930 changed files`、`Claude Code UI` 等旧叙事。
3. 负控：`--self-test` 在临时副本里分别制造坏链、缺图、事实漂移，三者必须非 0 并命名文件。
4. 新增 `.github/workflows/docs.yml`：paths 覆盖 `README.md`、`docs/**`、`package.json`；运行 `npm run docs:check`。
5. 在 `package.json` 加 `docs:check` 脚本；写 `docs/development/docs.md`，记录 16 张图的再生步骤、manifest 更新、翻译同步，并链接 `docs/operations/releasing.md` 的发布后 ff main 步骤。
6. 跑全量检查、负控、YAML 解析；把输出写进 Notes。

## AC

- [ ] AC1：`npm run docs:check` 退出 0，覆盖 links/images/facts/i18n/screenshots。
- [ ] AC2：`node scripts/docs-check.mjs --self-test` 退出 0；坏链、缺图、事实漂移三类负控各自非 0，stderr 命名具体文件。
- [ ] AC3：`.github/workflows/docs.yml` 在 `README.md`、`docs/**`、`package.json` 变更时运行 `npm run docs:check`；YAML 可解析。
- [ ] AC4：`docs/development/docs.md` 写明 16 张图的再生步骤与 manifest 更新；发布检查单引用它，并包含 `release-ff-main-after-publish` 的“main 已 ff 到 release tag”完成条件。
- [ ] AC5：脚本按 260 行上限拆分；无新依赖；`scripts/docs-check.test.mjs` 显式运行（`scripts/*.test.mjs` 不进 suite 派发）。
- [ ] AC6：`git diff --name-only` 只列本任务 Touches；不修改产品运行时代码。

## DoD

- 本地与 CI 使用同一条 `npm run docs:check`。
- 负控是真实执行出来的红，不是伪造输出。
- 检查对新增 Provider/locale/翻译/截图有明确失败信息，人能按提示修复。

## Touches

- scripts/docs-check.mjs
- scripts/docs/links.mjs (new)
- scripts/docs/images.mjs
- scripts/docs/facts.mjs (new)
- scripts/docs/i18n.mjs
- scripts/docs/selftest.mjs (new)
- scripts/docs-check.test.mjs (new)
- .github/workflows/docs.yml (new)
- package.json
- docs/development/docs.md (new)
- tasks/docs-check-ci.md

## Notes

- 不新增 npm 依赖；PNG 头、Markdown 链接、YAML 路径都用现有 Node/文件能力。
- 截图新鲜度只警告不 fail（manifest 的 capturedAt 距最新 tag > 60 天）。
- 发布钩子以文档检查单形式落地，不把截图采集塞进 release.yml（需要浏览器与隔离实例，成本过高）。
- 发布后 ff main 由 `release-ff-main-after-publish` 实现；本任务的检查单只引用它，不重复改 release.yml。
