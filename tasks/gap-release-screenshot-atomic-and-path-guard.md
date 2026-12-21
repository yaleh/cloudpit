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

- [ ] AC1 `node --test scripts/docs-check.test.mjs` 退出 0，含 `absolute-path` 负控：含 `/srv/secret` 的夹具报红并点名；含 `/work/northwind` 与 `https://…` 的夹具放行。
- [ ] AC2 原子性：一例让某页在写入后失败，断言 `docs/screenshots` 与 manifest 保持运行前内容（逐字节），临时目录不残留于目标路径。
- [ ] AC3 确定性等待：diagnostics 条目在 feature 列表就绪（含 `Reply suggestions`）后才截图；把 marker 移除的副本必须在等待处超时/失败，而不是截到 "No features registered"。
- [ ] AC4 成功路径：完整采集退出 0 后 `node scripts/docs-check.mjs --scope screenshots` 退出 0，PNG/manifest 全部就位。
- [ ] AC5 `npm run typecheck`（含 scripts tsconfig）退出 0。

## DoD

真实跑一次采集：成功路径产出完整 docs/screenshots + manifest 并通过 docs-check；原子性负控真实保留旧目录；绝对路径负控真实报红且 `/work/` 放行。docs/development/docs.md 更新，命令/exit/差异读数写入 Evidence。

## Touches

- tasks/gap-release-screenshot-atomic-and-path-guard.md
- scripts/docs/capture-screenshots.mjs
- scripts/docs/capture-plan.mjs
- scripts/docs/manifest.mjs
- scripts/docs-check.test.mjs
- docs/development/docs.md
