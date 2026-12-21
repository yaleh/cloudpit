---
id: gap-release-rehearsal-test
title: 发布彩排：临时仓库中跑 release-it 并断言同步与门禁
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
  priority: P1
---
## Proposal

v3.3.1 的修复靠手工彩排验证；彩排中一次 `git checkout -- package.json` 回退掉了新的 `version` 脚本，于是 tag 漏带它；一个不存在的 `before:npm:publish` 钩子也通过了 CI，让 main 的 Docs Check 变红。没有机械彩排。

Proposal：新增测试 `scripts/release/rehearse-release.test.mjs`（由 test:scripts 拾取）：创建临时 git repo/clone，拷贝真实 `.release-it.json`/`package.json`/`docs`/`scripts`，在一次性分支上覆盖 `github.release=false`、`git.push=false`、`npm.publishArgs=["--dry-run","--ignore-scripts"]`，跑 `release-it --ci --increment=<next>`，断言 release commit 含 bump 后的 `docs/admin/diagnostics.md` 且日志出现 `npm run docs:check`。负控：删掉 package.json 的 `version` 脚本，或把钩子改名为 `before:npm:publish`，彩排必须失败。

<!-- dedup-ref --> 机制去重：开放集合无发布彩排测试；`docs-check-ci`（done）是 docs:check 本体，store 对 `before:npm:release` 零命中。独立立案。

## Plan

1. `scripts/release/rehearse-release.test.mjs`：临时 repo 准备（拷贝真实配置/文档/脚本，改 release-it 覆盖），跑 `release-it --ci --increment=<next>`。
2. 正臂断言：release commit 含 `docs/admin/diagnostics.md` 的 bump 版本；日志含 `npm run docs:check`。
3. 负控两侧：删除 package.json 的 `version` 脚本 ⇒ 失败；`before:npm:release` 改名为 `before:npm:publish` ⇒ 失败。
4. 确保 `test:scripts` 拾取该文件；`docs/operations/releasing.md` 记录彩排命令；如需要把该测试纳入 `package.json` 的 test:scripts。

## AC

- [x] AC1 `node --test scripts/release/rehearse-release.test.mjs` 退出 0：正臂 release commit 含 bump 的 `docs/admin/diagnostics.md`，日志含 `npm run docs:check`。
- [x] AC2 负控：删除 package.json 的 `version` 脚本 ⇒ 彩排失败（非零），测试断言。
- [x] AC3 负控：钩子改名 `before:npm:release`→`before:npm:publish` ⇒ 彩排失败，测试断言。
- [x] AC4 该测试被 `test:scripts` 拾取（`npm run test:scripts -- --test-name-pattern=rehearse` 或等价跑通）；`docs/operations/releasing.md` 记录彩排用法。

## DoD

真实在临时仓库跑一次彩排：正臂产出 release commit 并断言 docs bump 与 docs:check；两条负控真实失败。文档记录命令，读数（commit 内容、日志、负控退出码）写入 Evidence。

## Touches

- tasks/gap-release-rehearsal-test.md
- scripts/release/rehearse-release.test.mjs (new)
- docs/operations/releasing.md
- package.json

## Evidence

（2026-12-21，worktree `gap-release-rehearsal-test`，实现 commit `3ac14ff74`）

- 正臂：`node --test scripts/release/rehearse-release.test.mjs` 退出 0。release commit subject = `chore(release): v3.3.3`；`git show --name-only` 含 `docs/admin/diagnostics.md`；该文档 `"version"` = `3.3.3`（= bump 后 `package.json` 版本）；日志含 `✔ npm run docs:check`。
- 负控 1（删除 `package.json` 的 `version` 脚本）：release-it 退出 1；日志含 `✖ npm run docs:check` 与 `docs/admin/diagnostics.md:19: version-mismatch-package-3.3.3`；release commit 未产生（HEAD 仍是 fixture baseline）。
- 负控 2（`before:npm:release`→`before:npm:publish`）：release-it 退出 0（静默忽略未知钩子名），但日志不含 `npm run docs:check`；`verdict()` 返回 `ok=false`（gate 未运行 ⇒ 彩排判负）。
- AC4 拾取：`node scripts/list-script-tests.mjs` 列出 `scripts/release/rehearse-release.test.mjs`；`node --test --test-name-pattern=rehearse --test-concurrency=16 "scripts/**/*.test.mjs"`（选项必须在 glob 之前——Node 24 会把后置选项忽略，故 `npm run test:scripts -- --test-name-pattern=…` 实为跑全量）退出 0，`tests 92 / pass 92 / fail 0`，其中 3 条为彩排用例；`npm run release:rehearse` 亦退出 0。
- `npm run typecheck` 退出 0；`docs:check` 的 links/facts/i18n/screenshots/readme scope 均 ok。
- `registry-bare-filename-scan.js --check` 退出 1：`RED: known-sample supervisor-bus-identity.sh not found by scan`，非本任务改动所致（本仓库不是 quay-shaped tree，develop 基线同样复现；driver 判 not-applicable）。
- `anti-drift-touches-check.js` 退出 0：3 actual files，全部在 Touches 内。

## ADR-007

该轴仍暗,理由:仅新增 scripts/ 彩排测试与运营文档，未改模块分层或依赖边
