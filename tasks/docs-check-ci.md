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

1. 把已存在的 `scripts/docs-check.mjs` 收口为 CLI；按 260 行上限拆分 `scripts/docs/links.mjs`、`scripts/docs/images.mjs`、`scripts/docs/facts.mjs`、`scripts/docs/i18n.mjs`、`scripts/docs/selftest.mjs`；共享读取/契约拆到 `scripts/docs/fact-readers.mjs`、`scripts/docs/readme-contract.mjs`。
2. 事实钉子：从 `server/modules/providers/provider.registry.ts` 静态读注册键（7），从 `src/modules/i18n/locales` 读 locale 数（12），从 `package.json` 读版本；禁止 `2,200 non-merge`、`930 changed files`、`Claude Code UI` 等旧叙事。
3. 负控：`--self-test` 在临时副本里分别制造坏链、缺图、事实漂移，三者必须非 0 并命名文件。
4. 新增 `.github/workflows/docs.yml`：paths 覆盖 `README.md`、`docs/**`、`package.json`；运行 `npm run docs:check`。
5. 在 `package.json` 加 `docs:check` 脚本；写 `docs/development/docs.md`，记录 16 张图的再生步骤、manifest 更新、翻译同步，并链接 `docs/operations/releasing.md` 的发布后 ff main 步骤。
6. 跑全量检查、负控、YAML 解析；把输出写进 Notes。

## AC

- [x] AC1：`npm run docs:check` 退出 0，覆盖 links/images/facts/i18n/screenshots。
- [x] AC2：`node scripts/docs-check.mjs --self-test` 退出 0；坏链、缺图、事实漂移三类负控各自非 0，stderr 命名具体文件。
- [x] AC3：`.github/workflows/docs.yml` 在 `README.md`、`docs/**`、`package.json` 变更时运行 `npm run docs:check`；YAML 可解析。
- [x] AC4：`docs/development/docs.md` 写明 16 张图的再生步骤与 manifest 更新；发布检查单引用它，并包含 `release-ff-main-after-publish` 的“main 已 ff 到 release tag”完成条件。
- [x] AC5：脚本按 260 行上限拆分；无新依赖；`scripts/docs-check.test.mjs` 显式运行（`scripts/*.test.mjs` 不进 suite 派发）。
- [x] AC6：`git diff --name-only` 只列本任务 Touches；不修改产品运行时代码。

## DoD

- 本地与 CI 使用同一条 `npm run docs:check`。
- 负控是真实执行出来的红，不是伪造输出。
- 检查对新增 Provider/locale/翻译/截图有明确失败信息，人能按提示修复。

## Touches

- scripts/docs-check.mjs
- scripts/docs-check.test.mjs (new)
- scripts/docs/links.mjs
- scripts/docs/images.mjs
- scripts/docs/facts.mjs (new)
- scripts/docs/fact-readers.mjs (new)
- scripts/docs/readme-contract.mjs (new)
- scripts/docs/i18n.mjs
- scripts/docs/selftest.mjs (new)
- docs/development/docs.md (new)
- docs/operations/releasing.md
- docs/README.i18n.md
- .github/workflows/docs.yml (new)
- package.json
- tasks/docs-check-ci.md

## Notes

- 不新增 npm 依赖；PNG 头、Markdown 链接、YAML 路径都用现有 Node/文件能力（测试里的 YAML 解析用仓库已有的 `yaml` 依赖）。
- 截图新鲜度只警告不 fail（manifest 的 capturedAt 距最新 tag > 60 天）。
- 发布钩子以文档检查单形式落地，不把截图采集塞进 release.yml（需要浏览器与隔离实例，成本过高）。
- 发布后 ff main 由 `release-ff-main-after-publish` 实现；本任务的检查单只引用它，不重复改 release.yml。
- 相对链接扫描排除 `docs/README.md` 明确标注为 dated internal records 的 6 个目录（proposals/plans/evidence/experiments/analysis/prototypes），产品文档（README、user/admin/reference/development/operations/architecture、翻译）全部覆盖。
- 全量检查输出（`npm run docs:check --silent`，exit 0）：
  ```
  docs-check links: ok (78 markdown files)
  docs-check images: ok (78 markdown files)
  docs-check facts: ok (7 providers, 12 locales, package v3.1.0)
  docs-check i18n: ok (11 translations, 12 headings, 3 images, 43 links)
  docs-check screenshots: ok (16 entries, files, readings and gallery)
  docs-check readme: ok (13 sections, 7 providers, 14 settings sections, 8 workspace tabs, 3 images, 50 links)
  ```
- 负控输出（`node scripts/docs-check.mjs --self-test`，exit 0）：links-bad/images-bad/facts-bad/i18n-heading-bad/i18n-image-bad 均 exit 1；bad-link 与 bad-image 的 stderr 命中 `docs/guide.md:4: missing-link-target ./missing.md` / `missing-image-file ./missing.png`，facts-bad 的 stderr 命中 `docs/admin/diagnostics.md:5: version-mismatch-package-1.2.3 9.9.9`。
- YAML 解析输出：`yaml` 解析键 `name,on,permissions,concurrency,jobs`，`on.pull_request.paths` = `README.md|docs/**|package.json`，`on.push.paths` 相同，job step 为 `npm run docs:check`。
- 裸文件名扫描：`registry-bare-filename-scan.js --check` 在本 worktree 与 develop 根检出均返回 1，原因相同（canary 载体 `plugin/scripts/quay-deliver.ts` 不存在于本仓库）；按 not-applicable 记录，非本任务引入（未在仓库内安放 carrier）。

## Evidence

- AC1：`npm run docs:check --silent` exit 0，六个 scope 均 ok（links 78 markdown files；images 78；facts 7 providers/12 locales/v3.1.0；i18n 11 translations；screenshots 16 entries；readme 13 sections）。
- AC2：`node scripts/docs-check.mjs --self-test` exit 0（9 臂，其中 links-bad/images-bad/facts-bad 均 exit 1，自测断言 stderr 命名 `docs/guide.md` / `docs/admin/diagnostics.md`）；`node --test scripts/docs-check.test.mjs` 的 facts 用例在同一临时副本上分别制造 Provider 新增、locale 新增、孤立翻译文件、额外 PNG、版本漂移，断言 stderr 逐条命名 `README.md`、`docs/reference/providers.md`、`docs/README.i18n.md`、`docs/README.fr.md`、`docs/README.es.md`、`docs/screenshots/extra.png`、`docs/admin/diagnostics.md`。
- AC3：`.github/workflows/docs.yml` 由 `yaml` 解析成功（键 name/on/permissions/concurrency/jobs）；`on.pull_request.paths` 与 `on.push.paths` 均为 `README.md`、`docs/**`、`package.json`；steps 含 `actions/checkout@v6`、`actions/setup-node@v6`（node-version 22）和 `run: npm run docs:check`；`node --test scripts/docs-check.test.mjs` 该用例通过。
- AC4：`docs/development/docs.md` 列出全部 16 个 slug（home-overview…cockpit-remote）、6 步再生流程（seed → acceptance-instance start → capture-screenshots → --only 单页合并 → stop → docs:check/self-test）、manifest 字段/合并更新与截图新鲜度；`docs/operations/releasing.md` 发布检查单新增 `docs/development/docs.md` 引用与 `release-ff-main-after-publish` 条目（原文含 “main 已 ff 到 release tag” 完成条件）；docs:check 的 links/readme/facts 均通过。
- AC5：`wc -l`：docs-check.mjs 182、docs-check.test.mjs 157、docs/links.mjs 245、docs/images.mjs 203、docs/facts.mjs 237、docs/i18n.mjs 256、docs/selftest.mjs 183、docs/fact-readers.mjs 104、docs/readme-contract.mjs 80（全部 ≤260）；`npx tsc --noEmit -p scripts/tsconfig.json` exit 0、`oxlint` exit 0；`package.json` 仅新增 `"docs:check": "node scripts/docs-check.mjs"`，无新依赖（生产脚本仅 import `node:*` 与本地 `./`）；`node --test scripts/docs-check.test.mjs` 显式运行 5/5 通过（含“npm run docs:check”用例与 260 行/import 断言）。
- AC6：实现提交 `ff0d20047` 仅改 Touches 中文件（`git show --name-only` 14 个文件），无 `server/`、`src/`、`shared/` 产品运行时代码改动；Touches 已通过 task_write 补齐新增文件后复核：`anti-drift-touches-check --task docs-check-ci --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task docs-check-ci — 14 actual file(s), all within declared Touches (15 glob(s))`（exit 0）。

该轴仍暗,理由:本任务只调整 docs、scripts/docs 检查脚本、CI 工作流与 package.json 脚本项，未改 shared/src/server 的模块边界与导入图，没有可量化的 L_D/L_G 新读数。

## Blocker

**2026-12-16T14:21:32.513Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts:   AssertionError [ERR_ASSERTION]: quay-fleet was not found (checked QUAY_FLEET_BIN, PATH and /tmp/quay-suite-mfidocsc-jjOZi3/quay-run-mfidocsc/home/.quay-fleet/bin/quay-fleet); this contract suite is fail-closed because an unchecked contract is not a contract. Set CONTRACT_TESTS_ALLOW_MISSING_FLEET= [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts,server/modules/providers/tests/session-synchronizer-exclusions.test.ts,server/modules/projects/tests/session-filter-realdata.test.ts,server/modules/quay/tests/contracts/fleet-cli-contracts.test.ts,server/modules/providers/tests/session-rename-writeback.test.ts,server/modules/voice-realtime/tests/voice-realtime-omission-fill-params-source.test.ts]
- run_id：wk-prod-anchor
- session_id：bd8bca5c-94f6-4648-af7a-5f59f1649196
