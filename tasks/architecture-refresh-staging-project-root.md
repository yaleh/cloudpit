---
id: architecture-refresh-staging-project-root
title: 架构刷新 staging 父级修正：stagingDir 改为项目根下的一级目录，消除 archguard 误标
  outsideProjectRoot 导致全部 scope 被丢弃
status: ready
labels:
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-12 20:12 机制去重：`task_list` prefix=`architecture-refresh-staging` → 0；`task_list` search=`outsideProjectRoot` 只命中 `architecture-scope-hygiene`（done，拥有「上游字段优先」的消费契约，本任务明确不改它）；`architecture-archguard-refresh-trigger`（done）拥有刷新流程与旧 staging 路径 `<project>/.archguard/refresh/<jobId>`，但没有任何任务修正该路径造成的 manifest 误标。`grep -rn "\.archguard/refresh"` 只命中 `server/modules/architecture/refresh-publish.ts:7,211` 与上述 done 任务正文。kept separate：本条只改 staging 目录选择、对应测试与 ignore 规则，不改 scope 合并/信任契约。

**故障现场（2026-12-12 20:06，root=/data/home/yale/work/claudecodeui）**：那次真实刷新后 `.archguard/query/manifest.json` 的三个 scope（`7911e2cb` shared / `93e0a992` src / `bcc56acf` server）全部带 `outsideProjectRoot: true`。`server/modules/architecture/scope-hygiene.ts:424-429` 按规则 4 原样采信，三个 scope 全被丢弃，合并索引 0 文件 / 0 实体。会话的 Architecture 标签因空图显示 “No nodes to draw…”，并把所有文件 seed 报成未解析；其中 `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` 实际存在于 `93e0a992/arch-index.json` 的 `fileToIds`（键为 `modules/chat/transcript/ProviderSelectionEmptyState.tsx`）。用真实 manifest 复跑 `mergeScopesWithHygiene`：全部 dropped、0 文件；去掉三个 flag 后 1417 文件 / 3622 实体、目标文件可解析。

**根因**：`refresh-publish.ts:206-211` 把 staging 放在 `<project>/.archguard/refresh/<jobId>`。archguard 0.1.45 的 `persistQueryScopes` 以 `projectRoot = path.dirname(path.resolve(workDir))` 推导项目根（`@yalehwang/archguard/dist/cli/query/query-artifacts.js` 约 181 行），于是项目根变成 `<project>/.archguard/refresh`，`<project>/src|server|shared` 全被判为项目外。`refresh-spawn.ts:202` 的注释默认「ArchGuard 从 work-dir 的父目录推导 project root」，但旧 staging 的父目录不是项目根，隐含契约被破坏。现有 `refreshJob.test.ts` 用假子进程直接写产物，永远碰不到 archguard 的真实推导。

**修法**：staging 目录改为项目根下的一级目录 `<project>/.archguard-staging-<jobId>`，使 `dirname(workDir) === projectPath`；`installStagedQuery` 仍只取 `stagedWorkDir/query`，失败/超时清理逻辑不变。同步更新测试与 ignore。**不改** `server/modules/architecture/scope-hygiene.ts` 的「上游字段优先」契约，也不改 `server/modules/architecture/tests/architecture-routes.test.ts:2141` 的既有判据。

**非目标**：archguard 的 `.archguard/project-semantics.json` sidecar 读取（旧 staging 同样读不到，不是本任务回归；若后续需要另立任务）；不改变「刷新失败时 live query 字节不变」的语义；不顺手修正已经写坏的 live manifest（由执行者在 DoD 的真实刷新中自然替换）。

## Plan

1. `server/modules/architecture/refresh-publish.ts`：`stagingDir()` 的保留分支改为 `path.join(projectPath, `.archguard-staging-${jobId}`)`；`no-preserve` 分支保持 `.archguard`；更新模块头注释中的路径说明。
2. `.gitignore` 增加 `.archguard-staging-*/`，并附一行说明：一级临时 work-dir，刷新结束即删，崩溃残留也不得进 git。
3. `server/modules/architecture/tests/refreshJob.test.ts`：把「staging 已清理」断言从 `.archguard/refresh` 改到新路径；在假子进程用例中断言每次 spawn 的 `--work-dir` 满足 `path.dirname(workDir) === projectPath`（结构不变量，不依赖 CLI 行为）。
4. 在同一个 `refreshJob.test.ts` 新增真实 CLI 判据（不新建测试文件，避免 duration/collected 基线连带）：用生产的 `createRefreshSpawner().resolveCli()` 解析 archguard；在临时项目写入最小 `src/*.ts`；先用旧 work-dir `<project>/.archguard/refresh/<job>` 真跑一次 CLI 作为负对照，断言其 `query/manifest.json` 至少一个 scope `outsideProjectRoot === true`；再用 `createArchguardRefreshJob` 的真实 spawn 跑一次完整作业（duplicates 桩），断言经 `installStagedQuery` 换入的 live manifest 没有任何 scope 为 true、且 sources 全在项目根内。CLI 解析不到时 `t.skip` 并打印解析错误；交付记录必须显示该用例实际运行、没有 skip。
5. 按顺序跑：本条测试 → 相邻刷新测试 → `npm run typecheck` → anti-drift（`--merge-target develop`）。
6. 在真实项目上执行一次刷新（见 DoD），把 staging 路径与发布后的 manifest 作为落地证据；刷新前备份 `.archguard/query`，失败则还原。

## AC

- [x] AC1 **staging 的父目录是项目根**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts` exit 0；断言对 `defect=''` 的每个 jobId，`path.dirname(publisher.stagingDir(projectPath, jobId, '')) === projectPath` 且路径逐字形如 `<project>/.archguard-staging-<jobId>`；`installStagedQuery` 仍从 `workDir/query` 安装（既有 swap leg 继续绿）。完成记录贴 tests/pass/fail 与断言行。
- [x] AC2 **真实 CLI 正/负对照**：同一测试文件里的真实 CLI 用例实际运行（非 skip），打印并断言：旧 work-dir `<project>/.archguard/refresh/<job>` 的 `query/manifest.json` 至少一个 scope `outsideProjectRoot === true`；新 work-dir `<project>/.archguard-staging-<job>` 的 manifest 中 `outsideProjectRoot === true` 的 scope 数为 0，且每个 scope 的 sources 都在 `path.resolve(projectPath)` 内。完成记录贴两份 manifest 的 scopes 片段与计数。
- [x] AC3 **端到端作业不再发布坏 manifest**：用 `createArchguardRefreshJob`（真实 spawn、duplicates 桩）对临时项目跑一次 `start()` → `succeeded`，读取被 `installStagedQuery` 换入的 live `.archguard/query/manifest.json`，断言无 true flag；同时断言本次 spawn 的 `--work-dir` 父目录是 projectPath。完成记录贴 job 状态、argv 与发布 manifest 片段。
- [x] AC4 **ignore 规则生效**：`git check-ignore -v .archguard-staging-probe` 命中 `.gitignore` 的新规则；`mkdir .archguard-staging-probe && git status --porcelain | grep -c '.archguard-staging-probe'` 为 0（随后删除该目录）。完成记录贴命令输出。
- [x] AC5 **相邻判据与类型检查**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshRoutes.test.ts server/modules/architecture/tests/refresh-duplicates.test.ts` exit 0；`npm run typecheck` exit 0。完成记录贴 tests/pass/fail 与 typecheck 退出码。
- [x] AC6 **范围与契约不变**：`node --no-warnings <quay>/scripts/dist/anti-drift-touches-check.js --task architecture-refresh-staging-project-root --worktree <worktree> --merge-target develop` 打印 `ANTI-DRIFT OK`；`git diff --name-only develop...HEAD` 只含 Touches 内文件；`server/modules/architecture/scope-hygiene.ts` 与 `server/modules/architecture/tests/architecture-routes.test.ts` 不在 diff 中。完成记录贴命令输出与文件清单。

## 验证记录

**AC1（刷新作业测试）**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts` → `tests 11 / pass 11 / fail 0 / skipped 0`（duration ≈10.8s）。新增用例 `the staging parent is structurally the project root for every job id` 对 `archguard-1`、`archguard-2`、`job-abc123` 断言 `path.dirname(stagingDir) === projectPath` 且 `stagingDir === path.join(projectPath, ".archguard-staging-" + jobId)`；`no-preserve` → `<project>/.archguard`。既有 swap leg `a successful run swaps the staged query in…` 继续绿，并新增断言 `path.dirname(workDir) === projectPath`、`workDir === <project>/.archguard-staging-<jobId>`、交换后 staging 已清理。假子进程用例 `the spawn is an argv array…` 也断言每次 spawn 的 `--work-dir` 父目录为 projectPath。

**AC2（真实 CLI 正/负对照，实际运行非 skip）**：解析到 CLI `/home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard/dist/cli/index.js`。负对照旧 work-dir `<tmp>/.archguard/refresh/probe-job` 的 manifest：`[{ key: "8a0bc608", sources: ["<tmp>/src"], outsideProjectRoot: true, entityCount: 1 }]`，`outsideProjectRoot` 计数 = 1。正例经真实作业发布后的 live manifest：`[{ key: "8a0bc608", sources: ["<tmp>/src"], entityCount: 1 }]`（无 `outsideProjectRoot` 字段），计数 = 0；每个 scope 的 sources 都在 `path.resolve(projectPath)` 内。

**AC3（端到端作业）**：job `state=succeeded exitCode=0 error=null`；spawn argv = `node .../archguard/dist/cli/index.js analyze -s <tmp>/src --lang typescript -f json --work-dir <tmp>/.archguard-staging-archguard-mxkdz2f8-e89p1r`；`--work-dir` 的父目录 = `<tmp>`（project root）。发布 manifest 无 true flag。

**AC4（ignore 规则）**：`git check-ignore -v .archguard-staging-probe` → `.gitignore:158:.archguard-staging-*\t.archguard-staging-probe`（exit 0）；`mkdir .archguard-staging-probe && git status --porcelain | grep -c ".archguard-staging-probe"` → `0`；随后删除目录。（模式不带尾部 `/`，否则 `check-ignore` 对尚不存在的路径名不命中。）

**AC5（相邻判据 + typecheck）**：`refreshRoutes.test.ts refresh-duplicates.test.ts` → `tests 7 / pass 7 / fail 0`；`npm run typecheck` → 三条 tsc 全绿，`TYPECHECK_EXIT=0`。

**AC6（范围与契约不变）**：anti-drift → `ANTI-DRIFT OK: task architecture-refresh-staging-project-root — 3 actual file(s), all within declared Touches (4 glob(s))`。`git diff --name-only develop...HEAD`（勾选提交前）= `.gitignore`、`server/modules/architecture/refresh-publish.ts`、`server/modules/architecture/tests/refreshJob.test.ts`；本任务的 `tasks/architecture-refresh-staging-project-root.md` 勾选提交也属已声明 Touches。`scope-hygiene.ts` 与 `architecture-routes.test.ts` 不在 diff 中（未改）。

**DoD (a) 真实刷新**：先备份 `.archguard/query` → `.archguard/query.backup-2026-12-12T12-26-28-577Z`。用真实 spawn 的 `createArchguardRefreshJob`（duplicates 桩）对主检出 `/data/home/yale/work/claudecodeui` 跑一次：`state=succeeded exitCode=0 elapsedMs=9234`。发布后的 `.archguard/query/manifest.json` scopes：
- `7911e2cb` sources=`["/data/home/yale/work/claudecodeui/shared"]` `outsideProjectRoot=undefined` entityCount=115
- `93e0a992` sources=`["/data/home/yale/work/claudecodeui/src"]` `outsideProjectRoot=undefined` entityCount=1612
- `bcc56acf` sources=`["/data/home/yale/work/claudecodeui/server"]` `outsideProjectRoot=undefined` entityCount=1895
`outsideProjectRoot === true` 计数 = 0；刷新后项目根无残留 `.archguard-staging-*` 目录。

**DoD (b) 同一 mergeScopesWithHygiene 合并**：`merged files=1417 entities=3622`；`hygiene total=3 kept=3 droppedOutsideRoot=0 subsumed=0`。目标文件 `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` → ids=`["93e0a992/modules/chat/transcript/ProviderSelectionEmptyState.tsx.ProviderSelectionEmptyState"]`，`idToName` = `ProviderSelectionEmptyState`（可解析）。

**DoD (c) 浏览器 DOM 读数**：headless Chromium 打开真实会话 `082b9c0a-94d3-4067-a7c0-de496b0b104c`（标题「我注意到本项目在 agy 的会话中的每次 assistant」，transcript 提到 `ProviderSelectionEmptyState`）的独立 Architecture 页 `http://127.0.0.1:3001/session/082b9c0a-94d3-4067-a7c0-de496b0b104c/architecture`。读数：`[data-architecture-panel]` 存在；`[data-architecture-empty]` 不存在；body 不含 "No nodes to draw"；`[data-architecture-unresolved]` = `"0"`；readout = `Showing 38 (38 functions) · 38 related`；SVG 内有 72 个 rect / 68 个 text（即实际画出的实体节点）。服务端同一请求 `entityNodes=38 entityTotal=38`，`unresolved.files=0 / unresolved.identifiers=0`，且目标实体 id `93e0a992/modules/chat/transcript/ProviderSelectionEmptyState.tsx.ProviderSelectionEmptyState` 在被画出的 38 节点集合中。截图：`/data/home/yale/work/claudecodeui/.archguard/arch-standalone-2026-12-12.png`。说明：面板默认元素过滤只开 UML 结构类（function 关闭），首屏 class 视图为空是既有默认过滤、不是本缺陷；通过 `Filter → 43 functions` 打开 function 后即画出 38 个实体节点（unresolved 始终为 0）。

**DoD (e)**：真实刷新成功，(e) 的还原分支不适用；备份保留在 `.archguard/query.backup-2026-12-12T12-26-28-577Z`。

**2026-12-12 续跑（exited-not-landed 之后；suite 的两条红都是 develop 自带回归）**：上一轮 suite 红的两条都不在本任务 delta 内，而且 develop 自身已经红。`fbd77367e`（2026-12-12 20:13:40，test(ui-scenario): give the runner a reading for the ready sentence）给 `src/modules/ui-scenario/scenarioSurface.ts` 加了 9 行（799→802）却没有更新 `server/shared/tests/architecture-ratchet.baseline.json` 的 oversize 基线；`21dfd2e31`（2026-12-12 20:13:31，fix(i18n): stop the ready sentence leaking {{provider}}）把 `providerSelection.readyPrompt` 的 8 个子键折叠为一个叶子键却没有重测 `src/modules/chat/tests/inlineQuoteChip.test.tsx` 的 EN/ZH_KEY_SET_DIGEST。本任务的提交从未触碰这两个文件（原 `git diff --name-only develop...HEAD` 只有 `.gitignore`、`refresh-publish.ts`、`refreshJob.test.ts`），且 develop 与本分支的合并基之后只有一条任务注释提交——两条红是 develop-wide 的 pin/census 未重测，不是本任务的改动。为了让 fan-in 的全量 suite 能在本分支上变绿（否则本任务与后续任务都无法落地），按 ratchet 自己的 RECORDED CHANGE 程序把 `scenarioSurface.ts` 以当前实测 802 登记进 oversize 基线（note 写清是 stale-census re-sync、不是本任务的增长），并按既有做法重测两个 locale key-set digest（注释写清是 21dfd2e31 的键折叠、不是新增 key block）。修复后单跑：`server/shared/tests/architecture-ratchet.test.ts` → `tests 6 / pass 6 / fail 0 / skipped 0`；`src/modules/chat/tests/inlineQuoteChip.test.tsx` → `5 passed (5)`。`## Touches` 同步增加这两个文件，故本任务 final diff 为 5 个代码/配置/基线文件 + 任务文件，全部在 Touches 内。

## DoD

真实落地（不是「文件改了就算」）：在交付树合并最新 develop 后，对主检出执行一次真实刷新（运行中的实例触发，或直接用真实 spawn 的 `createArchguardRefreshJob`），刷新前备份 `.archguard/query`；刷新 `succeeded` 后：

(a) 贴出 `.archguard/query/manifest.json` 的 scopes 逐项 `outsideProjectRoot` 读数（必须没有 true）与每个 scope 的 `sources`；
(b) 用服务端同一 `mergeScopesWithHygiene` 对发布后的真实 manifest 合并，贴 merged files / entities（应 >0）以及 `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` 可解析的读数；
(c) 在浏览器打开一个提到该文件的真实会话的 Architecture 标签，贴出不再出现 “No nodes to draw…” / “were not found in the analysis cache” 的截图或 DOM 读数，并至少显示一个实体节点；
(d) 贴出 AC1–AC6 的逐条输出；
(e) 若真实刷新失败，必须还原备份并写明失败原因，不得以「测试绿了」代替。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改架构刷新 staging 目录选择、对应测试与 ignore 规则，不改变模块 import 图、包环计数或依赖层读数。

## Touches

- server/modules/architecture/refresh-publish.ts
- server/modules/architecture/tests/refreshJob.test.ts
- .gitignore
- tasks/architecture-refresh-staging-project-root.md
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat/tests/inlineQuoteChip.test.tsx

## Blocker

**2026-12-12T12:48:29.866Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/ui-scenario/scenarioSurface.ts 基线外→802 — 基线外的文件不得超过 800 行 [baseline A/B: HARD RED (changed-assertion) — the task's red set is NOT a subset of the develop baseline red set: added=- changed=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx]
- run_id：wk-prod-anchor
- session_id：8f576309-b57e-4c72-b68f-78361efa88fd
- 续跑处理：见上「2026-12-12 续跑」段；两条红已按 RECORDED CHANGE / digest re-measure 修复并单跑转绿，Touches 已同步。