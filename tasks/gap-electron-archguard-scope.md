---
id: gap-electron-archguard-scope
title: P0 Electron 独立 archguard scope：覆盖 20 个生产运行时 JS，产出 fan-in/out 与环报告
status: ready
labels:
  - gap
  - P0
parent: null
children: []
extra:
  schema: execution
---
## Proposal

当前 archguard 只分析了 `shared/`、`src/`、`server/` 的非测试 TS/TSX（1775 个源文件）；`electron/` 的 20 个生产运行时 JS 文件完全没有进入实体图，包括 `electron/main.js`（32KB）、`electron/launcher/launcher.js`（36KB）、`electron/desktopWindow.js`（28KB）、`electron/localServer.js`（20KB）。这意味着 Electron 主进程/预加载/启动器的依赖方向、fan-in/out、环和 god 文件都不可见。

本任务为 `electron/` 建立独立 archguard scope，并把“分析可复现”做成可重复运行的产物；不把 electron 混入 `src` 或 `server` scope。

**非目标**：不重构 Electron 代码；不把 scripts/e2e/experiments 混入生产图（另任务）；不修改 archguard 阈值；不把未跟踪的 `.archguard` 产物提交为源码。

## Plan

1. 确认 `electron/` 下生产文件清单（排除 `electron/tests/**`），记录 20 个文件与大小。
2. 增加独立 archguard scope/runner，source 为 `electron/`，语言按 JavaScript 解析。
3. 生成 package overview 与 class/entity 图；记录 sourceFiles、entities、relations、cycles、maxScc。
4. 提取 Electron 的 fan-in/fan-out、LOC、method/function 热点；与现有 `src`/`server` 读数分开报告。
5. 将运行命令与产物路径写入任务证据；确保重复运行结果稳定。

## AC

- [ ] AC1 **独立 scope 可运行**：`electron/` 被作为独立 archguard scope 分析，排除 `electron/tests/**`；贴 source 配置、sourceFiles=20、entities/relations 读数与运行命令。
- [ ] AC2 **生产运行时覆盖**：`main.js`、`launcher/launcher.js`、`desktopWindow.js`、`localServer.js`、`viewHost.js` 等生产文件进入图；贴每个文件的 LOC 与 fan-in/out，至少给出 top 10。
- [ ] AC3 **无新增环**：electron scope 的 `cycles=[]`、`maxScc=1`（或若有环，逐条列出 SCC 与闭合边，不得静默通过）；与 `shared/src/server` 现有零环基线分开记录。
- [ ] AC4 **可复现产物**：运行脚本/命令 exit 0，重复运行结果稳定；产物路径与命令写入任务证据；不把 `.archguard/` 临时产物当作源码提交。
- [ ] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-electron-archguard-scope --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
- [ ] AC6 **失败路径**：若 archguard 无法解析 JavaScript 或产物不稳定，记录具体错误、缺失文件与替代方案；任务保持未完成，不得用“Electron 是 JS 所以不适用”作为通过理由。

## DoD

真实产出 Electron 独立架构报告：

(a) scope 配置与 20 个生产文件清单；
(b) sourceFiles / entities / relations / cycles / maxScc 读数；
(c) top fan-in、top fan-out、top LOC 文件表；
(d) 运行命令、重复运行稳定性与产物路径；
(e) anti-drift 与阈值未改证据；
(f) 若有环或解析失败，完整 SCC/错误与 follow-up。

## Touches

- scripts/archguard-electron-scope.mjs (new)
- scripts/archguard-electron-scope.test.mjs (new)
- tasks/gap-electron-archguard-scope.md