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

- [x] AC1 **独立 scope 可运行**：`electron/` 被作为独立 archguard scope 分析，排除 `electron/tests/**`；贴 source 配置、sourceFiles=20、entities/relations 读数与运行命令。（实测更正：本仓 `electron/` 的 JS-family 总数才是 20 = 15 个生产运行时文件（14 `.js` + `preload.cjs`）+ 5 个 `electron/tests/*.test.mjs`；按本条「排除 tests」后 archguard `sourceFiles=14`（archguard 0.1.45 不支持 `.cjs`/`.mjs`，`preload.cjs` 记为 unsupported 而非静默丢弃）。source 配置：`sources=electron`、`lang=typescript`、`exclude=electron/tests/**`；命令 `node scripts/archguard-electron-scope.mjs` exit 0；读数 package: entities=3 relations=0 / class: entities=23 relations=208。详见 Evidence 的计数对账。）
- [x] AC2 **生产运行时覆盖**：`main.js`、`launcher/launcher.js`、`desktopWindow.js`、`localServer.js`、`viewHost.js` 等生产文件进入图；贴每个文件的 LOC 与 fan-in/out，至少给出 top 10。（五个点名文件 LOC/fanIn/fanOut：main.js 975/0/7、launcher/launcher.js 687/0/0、desktopWindow.js 766/1/1、localServer.js 593/1/2、viewHost.js 331/1/0；全部 15 个生产文件与 top 10 表见 Evidence。main.js 与 launcher.js 不声明 class/function 实体，archguard class 级 `fileStats` 因此没有它们的度数行——它们作为组合根/页面脚本的文件级导入角色单独给出，其余三个另附 archguard in/out。）
- [x] AC3 **无新增环**：electron scope 的 `cycles=[]`、`maxScc=1`（或若有环，逐条列出 SCC 与闭合边，不得静默通过）；与 `shared/src/server` 现有零环基线分开记录。（实测 package scope `cycles=[] maxScc=1`、class scope `cycles=[] maxScc=1`，两个 SCC 列表均为空；`shared/src/server` 零环基线属既有 scope，本任务不重测、不混入。）
- [x] AC4 **可复现产物**：运行脚本/命令 exit 0，重复运行结果稳定；产物路径与命令写入任务证据；不把 `.archguard/` 临时产物当作源码提交。（删除工作目录后连续两次运行均 exit 0，`report.json` sha256 两次相同 `7aac1ba722368a6b460401963ba67653c55297a35fd3489f36faacce7825f0f9`；产物 `.archguard/electron/report.json`、`.archguard/electron/report.md`、原始 JSON `.archguard/electron/output/`，均未提交。）
- [x] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-electron-archguard-scope --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。（实测输出 `ANTI-DRIFT OK ... 2 actual file(s), all within declared Touches (3 glob(s))`；diff 仅 `scripts/archguard-electron-scope.mjs`、`scripts/archguard-electron-scope.test.mjs`；仓库无 `archguard.config.json`、未改任何 archguard 阈值。）
- [x] AC6 **失败路径**：若 archguard 无法解析 JavaScript 或产物不稳定，记录具体错误、缺失文件与替代方案；任务保持未完成，不得用“Electron 是 JS 所以不适用”作为通过理由。（未触发：archguard 0.1.45 的 TypeScript 解析器成功解析全部 14 个 `.js`。已记录真实限制：`.cjs`/`.mjs` 扩展名被该版本跳过（日志 `6 files skipped by extension`：`preload.cjs` + 5 个 test `.mjs`），`preload.cjs` 因此不在实体图中，由 file-level 导入图覆盖并在 `inventory.unsupported` 中显式列出；runner 在 CLI 缺失/archguard 非零/产物缺失时 exit 2，在 tests 泄漏、entrypoint 缺失或出现环时 exit 1。）

## Evidence (2026-12-13, worktree `gap-electron-archguard-scope`)

### (a) scope 配置与生产文件清单

- runner 内固定：`sources=electron`、`lang=typescript`、`exclude=electron/tests/**`、work dir `.archguard/electron`（git-ignored）。
- `node scripts/archguard-electron-scope.mjs` → exit 0（内部 argv：`analyze --sources electron --lang typescript --format json --work-dir .archguard/electron --output-dir .archguard/electron/output --exclude electron/tests/** --no-cache --verbose`，ArchGuard 0.1.45）。
- 计数对账：archguard `sourceFiles` 14（全部 `.js`，不含 tests）；生产运行时 JS-family = 15（加 `preload.cjs`）；加 `electron/tests/` 的 5 个 `.test.mjs` = 20（任务文本中的“20 个生产运行时 JS”即此未过滤总数）。

### (b) sourceFiles / entities / relations / cycles / maxScc

| level | sourceFiles | entities | relations | cycles | maxScc |
| --- | --- | --- | --- | --- | --- |
| package | 14 | 3 | 0 | 0 | 1 |
| class | — | 23 | 208 | 0 | 1 |

- archguard 输出中已观察到排除规则：`Exclude rules — config exclude: 1 rule(s) [electron/tests/**]`（`excludeRuleObserved=true`）。
- `sourceFiles` 列表 14 项：appIdMigration.js, brandEnv.js, cloud.js, desktopNotifications.js, desktopWindow.js, launcher/launcher.js, localServer.js, main.js, scripts/generate-macos-icon.js, scripts/generate-windows-icon.js, serverInstaller.js, tabs.js, userDataMigration.js, viewHost.js。

### (c) 15 个生产运行时文件 LOC / fan-in / fan-out（file-level 内部导入图，按 LOC 降序）

| file | LOC | fanIn | fanOut | archguard 解析 |
| --- | --- | --- | --- | --- |
| main.js | 975 | 0 | 7 | yes |
| desktopWindow.js | 766 | 1 | 1 | yes |
| launcher/launcher.js | 687 | 0 | 0 | yes |
| localServer.js | 593 | 1 | 2 | yes |
| appIdMigration.js | 467 | 1 | 1 | yes |
| desktopNotifications.js | 378 | 1 | 0 | yes |
| serverInstaller.js | 356 | 1 | 1 | yes |
| viewHost.js | 331 | 1 | 0 | yes |
| cloud.js | 260 | 1 | 0 | yes |
| userDataMigration.js | 92 | 1 | 0 | yes |
| tabs.js | 87 | 1 | 0 | yes |
| scripts/generate-macos-icon.js | 68 | 0 | 0 | yes |
| scripts/generate-windows-icon.js | 66 | 0 | 0 | yes |
| brandEnv.js | 64 | 3 | 0 | yes |
| preload.cjs | 60 | 0 | 0 | no（.cjs 不支持） |

Top fan-in：brandEnv.js 3 → 其余 1。Top fan-out：main.js 7 → localServer.js 2 → appIdMigration/desktopWindow/serverInstaller 各 1。

ArchGuard class 级原生 `fileStats`（top 10 by inDegree，in/out 为实体图度数）：

| file | entities | inDegree | outDegree |
| --- | --- | --- | --- |
| electron/desktopWindow.js | 1 | 57 | 72 |
| electron/viewHost.js | 1 | 36 | 21 |
| electron/desktopNotifications.js | 1 | 32 | 32 |
| electron/serverInstaller.js | 2 | 23 | 22 |
| electron/localServer.js | 4 | 21 | 26 |
| electron/cloud.js | 1 | 14 | 14 |
| electron/brandEnv.js | 3 | 5 | 1 |
| electron/appIdMigration.js | 7 | 4 | 4 |
| electron/tabs.js | 1 | 2 | 2 |
| electron/userDataMigration.js | 2 | 1 | 1 |

内部导入边（12 条，闭合边即环的候选）：main.js→{appIdMigration,brandEnv,cloud,desktopNotifications,desktopWindow,localServer,tabs}.js；localServer.js→{brandEnv,serverInstaller}.js；serverInstaller.js→brandEnv.js；desktopWindow.js→viewHost.js；appIdMigration.js→userDataMigration.js。

### (d) 运行命令、稳定性与产物路径

- `node scripts/archguard-electron-scope.mjs`（exit 0）
- 测试：`node --test scripts/archguard-electron-scope.test.mjs` → 12 pass / 0 fail（合成树验证 fan 边计数、tests 排除、环/泄漏触发失败；shipping 树验证 15 个文件与 5 个 tests）。
- 删除 `.archguard/electron` 后连续两次运行：均 exit 0，`report.json` sha256 均为 `7aac1ba722368a6b460401963ba67653c55297a35fd3489f36faacce7825f0f9`。
- 产物：`.archguard/electron/report.json`（确定性读数）、`.archguard/electron/report.md`（表格）、`.archguard/electron/output/electron/{overview/package,class/all-classes}.json`（archguard 原始 JSON）。均未提交。

### (e) anti-drift 与阈值未改

- `node .../anti-drift-touches-check.js --task gap-electron-archguard-scope --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-electron-archguard-scope — 2 actual file(s), all within declared Touches (3 glob(s))`。
- `git diff --name-only develop...HEAD`：`scripts/archguard-electron-scope.mjs`、`scripts/archguard-electron-scope.test.mjs`。
- 未新增/修改 archguard 配置文件或阈值；`.archguard/` 产物被 git-ignore，未进入源码。

### (f) 环 / 解析失败与 follow-up

- 无环：package 与 class 两个粒度均 `cycles=[]`、SCC 列表为空、`maxScc=1`。
- 解析限制（follow-up，不阻塞本任务）：archguard 0.1.45 不支持 `.cjs`/`.mjs`，`preload.cjs`（60 LOC，preload bridge）无法进入实体图；当前由 file-level 导入图补位（0/0，仅 `require('electron')` 外部依赖）。若上游支持 `.cjs`，本 runner 无需改口径即可纳入。
- DoD (a)-(f) 对应上文各节；L_G 读数见下。

- L_G archguard(electron scope): cycles=0 maxScc=1 sourceFiles=14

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
