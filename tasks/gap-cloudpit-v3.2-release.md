---
id: gap-cloudpit-v3.2-release
title: Cloudpit v3.2.0 发布：三处发布门红修复、版本钉、release notes 与外部发布窗口
status: ready
labels:
  - gap
  - release
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Cloudpit v3.1.0 之后 `develop` 已积累 5300 个提交（非 merge 855；71 `feat`、181 `fix`、0 个 breaking），且 `yaleh/develop` 落后本地 5299 个提交。`release.yml` checkout 的是 `yaleh/develop`，不先 push 就会把新版本发到旧代码上。本条把 v3.2.0（minor）的仓库侧准备做齐，并把外部发布窗口留给人工确认后执行。

仓库侧要做的三件发布门红：

1. `scripts/brand-allowlist-check.test.mjs` 红在 `scripts/docs/i18n.mjs:45` 的 `'CloudCLI UI'` 未进 allowlist。修法：把该文件加进 `scripts/brand-allowlist-check.mjs` 的 `upstream-ui-attribution`（`pattern: /CloudCLI UI/g`）的 `files`，保持 file-scoped，不放宽为全局规则。
2. `scripts/release/tests/fork-release-workflows.test.mjs` 的 README 守卫红：`siteboon/claudecodeui` 出现在 fork-notice 引用块外。修法：把 README `## Relationship to upstream` 段改成 blockquote（每行前缀 `> `），不改守卫。
3. `scripts/build-skew-check.test.mjs` 夹具仍写 `Restart=on-failure`，而 `scripts/restart-server-detached.sh` 现在要求 `Restart=always`（2026-12-12 的决定）。修法：第 217 行单元内容与第 249 行 `systemctl` stub 返回值都改为 `always`。

版本钉：`.github/workflows/release.yml` 的 `increment.default` 与描述示例改 `3.2.0`；`scripts/cloudpit-distribution-check.mjs` 的 `NEW_VERSION` 与文件头注释改 `3.2.0`；`scripts/cloudpit-distribution-check.test.mjs` 注释改 `3.2.0`，保留历史 `2.0.0` 兼容臂；新增 `docs/operations/cloudpit-v3.2.0-release-notes.md`。`package.json` / `package-lock.json` / `CHANGELOG.md` 由 release-it 写，不手改。

外部窗口（人工确认后执行）：push `yaleh develop` → `release.yml -f increment=3.2.0` → `desktop-release.yml -f tag=v3.2.0` → `cloudpit-distribution-check.mjs --release --version 3.2.0 --json` 必须 `exitCode: 0`、`violations: []` → 采集 `docs/evidence/cloudpit-v3.2.0-distribution-check.txt` 并提交。

## Plan

1. 三处发布门红按 Proposal 第 1–3 条修好；每条先跑对应守卫，红转绿。
2. 版本钉按 Proposal 改齐；`grep -RIn "3\.1\.0"` 在发布面只剩历史/任务文本。
3. 新增 `docs/operations/cloudpit-v3.2.0-release-notes.md`，按 v3.1.0 的结构写 Highlights / Upgrade / Distribution。
4. 预检：`npm run typecheck`、`npm run docs:check`、`npm run build`、`npm run test:client`、`bash scripts/test.sh`、`node --test --test-concurrency=4 "scripts/**/*.test.mjs"`、`npx tsx --tsconfig server/tsconfig.json --test scripts/cloudpit-distribution-check.test.mjs` 全部退出 0。`scripts/` 套件在 Node 24.21 下用 `--test-concurrency=16` 会产生 `'Promise resolution is still pending'` 假红，统一降到 4。
5. 预检通过后停下，等人工确认外部发布窗口。
6. 窗口执行后把 npm / GitHub Release / 桌面资产 / checker 的读数写回本任务并提交证据。

## AC

- [x] AC1 品牌守卫绿：`node --test scripts/brand-allowlist-check.test.mjs` 退出 0；`scripts/docs/i18n.mjs` 只通过 `upstream-ui-attribution` 的 file-scoped span 放行。
- [x] AC2 README 守卫绿：`node --test scripts/release/tests/fork-release-workflows.test.mjs` 退出 0；`## Relationship to upstream` 段每行以 `> ` 开头，守卫未改。
- [x] AC3 build-skew 绿：`node --test scripts/build-skew-check.test.mjs` 退出 0（9/9），夹具单元与 stub 均为 `Restart=always`。
- [x] AC4 版本钉一致：`release.yml` 的 `increment.default` 为 `3.2.0`；`cloudpit-distribution-check.mjs` 的 `NEW_VERSION = '3.2.0'`；测试注释同步且保留 `2.0.0` 历史臂。
- [x] AC5 release notes 存在：`docs/operations/cloudpit-v3.2.0-release-notes.md` 含 Highlights / Upgrade / Distribution 三节，`npm run docs:check` 退出 0。
- [x] AC6 预检全绿：Proposal 第 4 条列出的七条命令全部退出 0。
- [x] AC7 Release 工作流成功，`npm view @yalehwang/cloudpit version` 为 `3.2.0`，GitHub Release `v3.2.0` 存在
- [x] AC8 桌面资产可下载：`cloudpit-desktop-3.2.0-win-x64.exe`、`SHASUMS256-windows.txt`、`cloudpit-local-server-v3.2.0-win-x64.tar.gz(.sha256)`
- [x] AC9 分发核验：`GITHUB_TOKEN="$(gh auth token)" node scripts/cloudpit-distribution-check.mjs --release --version 3.2.0 --json` 退出 0、`violations: []`
- [x] AC10 证据留存：`docs/evidence/cloudpit-v3.2.0-distribution-check.txt` 记录命令、采集时间、退出码与完整 `--json` 输出并提交

## DoD

- 贴出 AC1–AC5 的命令末行与退出码；AC6 贴出七条预检的退出码。
- 贴出 AC7–AC10 的外部读数：npm 版本、`gh release view v3.2.0` 资产列表、checker 的完整 JSON、证据文件提交 SHA。
- 只改 `## Touches` 列出的文件；`package.json` / `package-lock.json` / `CHANGELOG.md` 只由 release-it 在发布窗口写入，仓库侧不手改。
- 预检未通过不得触发发布；预检通过后停在人工确认门。

## Evidence

仓库侧预检采集于 2026-12-17（worktree `task/gap-cloudpit-v3.2-release`，base `dee778548`）：

- AC1 `node --test scripts/brand-allowlist-check.test.mjs` → exit 0；`ℹ tests 11  ℹ pass 11  ℹ fail 0`。`scripts/brand-allowlist-check.mjs` 的 `upstream-ui-attribution`（`pattern: /CloudCLI UI/g`）`files` 为 `['scripts/cloudpit-distribution-check.mjs', 'scripts/docs/i18n.mjs']`，file-scoped，未放宽为全局规则。
- AC2 `node --test scripts/release/tests/fork-release-workflows.test.mjs` → exit 0；`ℹ tests 9  ℹ pass 9  ℹ fail 0`；守卫文件未改。README `## Relationship to upstream` 段 7 行正文全部以 `> ` 开头。
- AC3 `node --test scripts/build-skew-check.test.mjs` → exit 0；`ℹ tests 9  ℹ pass 9  ℹ fail 0`。夹具 unit 为 `[Service]\nRestart=always`，`systemctl` stub 返回 `Restart) echo always`。
- AC4 `.github/workflows/release.yml` 第 9 行 `default: "3.2.0"`（描述示例 `e.g. 3.2.0`）；`scripts/cloudpit-distribution-check.mjs` 第 47 行 `export const NEW_VERSION = '3.2.0'`；`scripts/cloudpit-distribution-check.test.mjs` 注释 `NEW_VERSION` (3.2.0) 且保留 `AC5: the historical 2.0.0 release is readable only through an explicit --version` 历史臂。`grep -RIn "3\.1\.0"` 在发布面只剩 `package.json` / `package-lock.json` / `CHANGELOG.md`（release-it 写入面）、历史 evidence 与 `docs/admin/diagnostics.md` 的样例输出。
- AC5 `docs/operations/cloudpit-v3.2.0-release-notes.md` 含 `## Highlights` / `## Upgrade` / `## Distribution`；`npm run docs:check` → exit 0，末行 `docs-check readme: ok (13 sections, 7 providers, 14 settings sections, 8 workspace tabs, 3 images, 50 links)`。
- AC6 七条预检退出码：`npm run typecheck` = 0；`npm run docs:check` = 0；`npm run build` = 0；`npm run test:client` = 0（`Test Files 477 passed`，`Tests 4391 passed | 1 skipped`）；`bash scripts/test.sh` = 0（`# pass 1124` / `# fail 0`，e2e `e2e/session-lifecycle-scenario.spec.ts passed=true`）；`node --test --test-concurrency=4 "scripts/**/*.test.mjs"` = 0（`ℹ tests 793  ℹ pass 793  ℹ fail 0`；首跑曾出现 3 条 `scripts/task-history-report.test.mjs` 对 `scripts/__fixtures__/task-history/frozen-10/tasks` 的瞬时 ENOENT，单跑该文件 15/15 绿、整套复跑 793/793 绿，判为共享 fixture 的并发抖动而非本任务 delta）；`npx tsx --tsconfig server/tsconfig.json --test scripts/cloudpit-distribution-check.test.mjs` = 0（`ℹ tests 9  ℹ pass 9  ℹ fail 0`）。
- AC7–AC10（待外部）本会话没有触发发布窗口：`npm view @yalehwang/cloudpit version` → `3.1.0`；`gh release view v3.2.0` → `release not found`。仓库侧停在人工确认门。


### 外部发布窗口（2026-12-17）

- AC7：GitHub Release `v3.2.0` 已创建（2026-12-16T23:16:41Z，run `49929235494` success）；`npm view @yalehwang/cloudpit version` → `3.2.0`（OIDC trusted publishing，provenance signed）。
- AC8：桌面/本地运行时资产已上传：`cloudpit-desktop-3.2.0-win-x64.exe`, `cloudpit-local-server-v3.2.0-win-x64.tar.gz`, `cloudpit-local-server-v3.2.0-win-x64.tar.gz.sha256`, `SHASUMS256-windows.txt`；pre-release `cloudpit-local-server-v3.2.0` 含 `.tar.gz` 与 `.sha256`（Desktop Release run `49931131788` success）。
- AC9：`GITHUB_TOKEN="$(gh auth token)" node scripts/cloudpit-distribution-check.mjs --release --version 3.2.0 --json` → exitCode `0`、`violations: []`（6 项检查：old-package / new-package / tarball-bin / repository / desktop-assets / ownership）。
- AC10：证据文件 `docs/evidence/cloudpit-v3.2.0-distribution-check.txt`（commit `9d491fcac`）记录命令、采集时间、退出码与完整 JSON。
- 发布阻塞与修复：首次 Desktop Release（run `49929881372`）在 Windows typecheck 失败——`taskHistoryReport.ts` 与 `TaskHistoryReport.tsx` 仅大小写不同，Windows 无法区分；修复提交 `a31f8cfc4`（重命名为 `taskHistoryReportModel.ts` 并更新 8 处 import，无行为变更），重跑 Desktop Release 成功。桌面资产由 `a31f8cfc4` 构建；`v3.2.0` tag 与 npm 3.2.0 的 provenance 指向 `c92f42219`。

## ADR-007

该轴仍暗,理由:本任务是发布准备（三处发布门红修复、版本钉与 release notes），不改模块依赖或文档/图轴，无可量的 L_D/L_G 读数。

## Touches

- tasks/gap-cloudpit-v3.2-release.md
- scripts/brand-allowlist-check.mjs
- README.md
- scripts/build-skew-check.test.mjs
- .github/workflows/release.yml
- scripts/cloudpit-distribution-check.mjs
- scripts/cloudpit-distribution-check.test.mjs
- docs/operations/cloudpit-v3.2.0-release-notes.md
- docs/evidence/cloudpit-v3.2.0-distribution-check.txt
- package.json
- package-lock.json
- CHANGELOG.md
