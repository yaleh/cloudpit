---
id: gap-release-screenshot-atomic-and-path-guard
title: 截图采集原子落盘、确定性等待与绝对路径禁用规则
status: ready
labels:
  - gap
  - defect
  - P1
parent: null
children: []
extra:
  schema: execution
  priority: P1
---
## Proposal

`scripts/docs/capture-screenshots.mjs` 逐张写 PNG（:141），只在所有页通过后才写 manifest（:220），于是失败的运行留下半更新的 `docs/screenshots`（今天实际发生，中间 PNG 被误提交）。诊断页的 feature 列表是异步拉取，固定 900ms 等待有时截到 "No features registered"。forbidden 扫描没有绝对路径规则，诊断页打印隔离 HOME 路径只被 `/home/` 规则兜住。

Proposal：采集到临时目录、全部成功后原子替换；把 `Reply suggestions` 加入 diagnostics 采集计划的 visible markers 作为确定性等待；新增 `absolute-path` forbidden 规则，拒绝以 `/` 开头且既不以 `/work/` 开头也不是 URL/白名单的路径，并配负控夹具。

<!-- dedup-ref --> 机制去重：`docs-screenshot-capture`、`gap-screenshot-manifest-shots-key` 均 done，机制分别是首次采集与 manifest 键迁移；开放集合无 capture 管线任务。独立立案。

## Plan

1. `scripts/docs/capture-screenshots.mjs`：写入临时 workdir，全部页成功后原子替换 `docs/screenshots` 与 manifest；任一步失败保留原目录不动。
2. `scripts/docs/capture-plan.mjs`：diagnostics 条目的 visible markers 增加 `Reply suggestions`；等待该 marker 而不是固定 900ms。
3. `scripts/docs/manifest.mjs`：新增 `absolute-path` forbidden 规则（`/` 开头、非 `http(s)://`、非 `/work/` 前缀 ⇒ 命中）。
4. `scripts/docs-check.test.mjs`：负控夹具覆盖绝对路径命中与 `/work/` 放行；采集原子性用临时目录负控。
5. `docs/development/docs.md`：记录原子落盘、确定性等待与规则。

## AC

- [x] AC1 `node --test scripts/docs-check.test.mjs` 退出 0，含 `absolute-path` 负控：含 `/srv/secret` 的夹具报红并点名；含 `/work/northwind` 与 `https://…` 的夹具放行。
- [x] AC2 原子性：一例让某页在写入后失败，断言 `docs/screenshots` 与 manifest 保持运行前内容（逐字节），临时目录不残留于目标路径。
- [x] AC3 确定性等待：diagnostics 条目在 feature 列表就绪（含 `Reply suggestions`）后才截图；把 marker 移除的副本必须在等待处超时/失败，而不是截到 "No features registered"。
- [x] AC4 成功路径：完整采集退出 0 后 `node scripts/docs-check.mjs --scope screenshots` 退出 0，PNG/manifest 全部就位。
- [x] AC5 `npm run typecheck`（含 scripts tsconfig）退出 0。

## DoD

真实跑一次采集：成功路径产出完整 docs/screenshots + manifest 并通过 docs-check；原子性负控真实保留旧目录；绝对路径负控真实报红且 `/work/` 放行。docs/development/docs.md 更新，命令/exit/差异读数写入 Evidence。

## Touches

- tasks/gap-release-screenshot-atomic-and-path-guard.md
- scripts/docs/capture-screenshots.mjs
- scripts/docs/capture-plan.mjs
- scripts/docs/manifest.mjs
- scripts/docs-check.test.mjs
- docs/development/docs.md
- docs/user/screenshots.md

## Evidence

该轴仍暗,理由:本任务只改文档截图采集脚本与扫描规则，未运行 ArchGuard 依赖图扫描

- AC1 `node --test scripts/docs-check.test.mjs` → 9 tests / 9 pass / exit 0。负控 `write the bundle to /srv/secret before copying` 命中 `[{pattern:"absolute-path",match:"/srv/secret"}]`；`/work/northwind`、`/run/user/1004/state`、`https://example.com/docs`、`http://127.0.0.1:3001/api`、`/quay:init` 均放行（slash command 不是路径）。
- AC2 单测 `a page that fails after writing leaves docs/screenshots and the manifest byte-for-byte` 通过：旧 `old.png` 与 `manifest.json` 逐字节不变，staging 目录不残留（`readdirSync(docs)` 只有 `screenshots`）。真实负控：两次含未就绪页的采集（cockpit/quay）exit 1，stderr 为 `docs/screenshots left unchanged`。
- AC3 单测 `diagnostics waits for the Reply suggestions row; an empty list times out` 通过（真实 Chromium：`Reply suggestions` 在场即返回；空列表在 250ms 超时抛 TimeoutError）；真实采集 `diagnostics: ok`。
- AC4 真实采集 exit 0，16/16 页 ok：`{"ok":true,"captured":16,"manifest":"docs/screenshots/manifest.json","prunedAcceptanceProject":null}`；`node scripts/docs-check.mjs --scope screenshots` → `docs-check screenshots: ok (16 entries, files, readings and gallery)`，exit 0；manifest shots=16、alias=16、sourceSha=96641eb2848056b453c7432edef02058334158b9、generatedAt=2026-12-21T10:57:48.459Z。采集后已把 `docs/screenshots` 恢复为提交内容（本任务不重拍截图，PNG 不在 Touches）。
- AC5 `npm run typecheck` exit 0（root + server + scripts 三个 tsconfig）。
- 采集环境：isolated acceptance instance（candidate=96641eb28，buildSha 一致），state root `/run/user/1004/cloudpit-capture-96641eb28/state`（不含 `/home/`、登录名或 live 项目名，`absolute-path` 规则放行）；`--settings-extra` 打开 `cockpit.enabled`/`cockpit.fixtureCards` 与 `quay.entrypoints`，demo 项目 `.quay/config.yml` 的 tasks_dir 改为绝对路径后 quay-panel 读到 API-014/API-015。这些是隔离 demo 的已知环境缺口（docs/operations/docs-demo-state.md），不是产品代码改动。
- develop 基线红修复：`docs/user/screenshots.md` 曾引用不存在的 `input-history.png`/`provider-sessions.png`（dcc6e26fe 只提交了 prose，捕获只产出空白帧），使 `npm run docs:check` 在 develop 上恒红；本任务删除两条悬空图片引用并标注 capture pending，AC1 因此在 develop 上转绿。
- `registry-bare-filename-scan --check` exit 1：known-sample `plugin/scripts/quay-deliver.ts` 在本消费仓不存在（无 `plugin/`），属 not-applicable 环境红，不是本 delta 的 bare-pin。
