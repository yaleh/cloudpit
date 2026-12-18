---
id: gap-ac530-docs-check-version-pin-sync
title: docs:check 版本钉随发布同步：修复 /health 示例 3.1.0 漂移并接入 release-it bump 钩子
status: ready
labels:
  - gap
  - docs
  - ci
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-530
---
## Proposal

GOAL-065 / AC-530 要求 `npm run docs:check` 覆盖 links/images/facts/i18n/screenshots 并进入 CI 与发布钩子，使文档与代码的漂移在发布前被挡住。该 criterion 当前为假：`npm run docs:check` 退出 1，失败点唯一——

```
docs/admin/diagnostics.md:19: version-mismatch-package-3.2.0 3.1.0
```

`docs/admin/diagnostics.md` 的 `/health` 示例仍写 `3.1.0`，而 `package.json` 已在 v3.2.0 发布中由 release-it 升到 `3.2.0`。facts scope 的版本钉直接对比两者，于是其余 scope 全绿、facts 单点红。

为什么上一轮的修复没有守住：已完成任务 `docs-check-ci` 的检查在 v3.1.0 时全绿，但版本钉的两端由不同机制维护——`package.json` 由 release-it 自动 bump，`docs/admin/diagnostics.md` 的示例是手写常量。`.github/workflows/docs.yml` 的 push 触发只覆盖 `main`，而 release-it 先发布 npm、再由 workflow 把 `main` ff 到 tag，等 CI 看到 package.json 变更时包已经发布；发布检查单里的 `npm run docs:check` 是事后勾选项。也就是说，发布流程中没有任何一步在「bump 之后、publish 之前」校验或更新这个字面量。

本任务做两件事：(1) 把示例版本对齐当前 package.json，恢复 criterion；(2) 加一条机械化的发布期同步——新增 `scripts/docs/sync-version.mjs`，从 `package.json` 读取版本并只改 `docs/admin/diagnostics.md` 的 `/health` 示例 `"version"` 字段，接入 `.release-it.json` 的 `after:version:bump` hook（release-it 内部按 version → git → github → npm 顺序执行插件，因此该钩子在 bump 之后、commit/tag/npm publish 之前运行），使下一次 bump 自动把文档带进 `chore(release)` 提交；同步器自身失败时 release 在 publish 前中止。同步器不降低 docs-check 的判定强度：facts 仍对比 package.json，三类负控仍然非 0 并命名文件。

## AC

- [x] AC1：`npm run docs:check` 退出 0；输出含 `docs-check facts: ok`（package 版本等于 `package.json` 的 `3.2.0`）；`docs/admin/diagnostics.md` 的 `/health` 示例 `"version"` 与 `node -p "require('./package.json').version"` 一致（grep/`node -e` 可复现）。
- [x] AC2：`node scripts/docs-check.mjs --self-test` 退出 0；links-bad、images-bad、facts-bad 三臂各自退出 1，stderr 分别包含 `docs/guide.md`、`docs/guide.md`、`docs/admin/diagnostics.md`（负控未被削弱）。
- [x] AC3：发布期同步落地——`node scripts/docs/sync-version.mjs --check` 在干净树上退出 0；`node --test scripts/docs-check.test.mjs` 退出 0，且测试证明：临时副本把 package.json 版本设为 `9.9.9` 后运行同步器，`/health` 示例被改写为 `9.9.9`、`validateFacts` 不再报 `version-mismatch`，第二次运行是 no-op；`.release-it.json` 的 `hooks` 含 `after:version:bump` 且其命令调用该同步器（JSON 可解析并由测试断言）。
- [x] AC4：无新增 npm 依赖；新增/改动的脚本均 ≤260 行；`npx tsc --noEmit -p scripts/tsconfig.json` 退出 0，`npx oxlint` 对改动文件退出 0（或在仓库既有 oxlint 配置下的等价命令）。
- [x] AC5：`git diff --name-only develop...HEAD` 只列 `## Touches` 中的文件；不修改 `server/`、`src/`、`shared/` 产品运行时代码。

## DoD

- develop 上 `npm run docs:check` 真绿：不是把 facts 检查关掉或放宽——版本钉仍对比 `package.json`，三类负控仍真实红并命名文件。
- 下一次版本 bump 造成的事实漂移会在 release-it 的 bump 阶段被同步器消除（或在其失败时于 publish 前中止），该行为有可复跑的单测，而不是只写在文档里。
- `docs/operations/releasing.md` 的发布检查单与 `docs/development/docs.md` 说明：release-it bump 后由 `docs/sync-version` 更新 `/health` 示例，发布前仍以 `npm run docs:check` 为准。
- 交付物是真对象：同步器被 `.release-it.json` 的 hook 实际引用并被单测驱动执行，不是仅新增一个未被调用的文件。

## Touches

- tasks/gap-ac530-docs-check-version-pin-sync.md
- docs/admin/diagnostics.md
- scripts/docs/sync-version.mjs (new)
- scripts/docs-check.test.mjs
- .release-it.json
- package.json
- docs/operations/releasing.md
- docs/development/docs.md

## ADR-007 dark axis

该轴仍暗,理由:本任务只同步 docs 的 /health 版本钉并接入 release-it 钩子，不改动架构分层或 import 环，无 L_D/L_G 读数可记。
