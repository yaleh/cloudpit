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

- [ ] AC1 **staging 的父目录是项目根**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshJob.test.ts` exit 0；断言对 `defect=''` 的每个 jobId，`path.dirname(publisher.stagingDir(projectPath, jobId, '')) === projectPath` 且路径逐字形如 `<project>/.archguard-staging-<jobId>`；`installStagedQuery` 仍从 `workDir/query` 安装（既有 swap leg 继续绿）。完成记录贴 tests/pass/fail 与断言行。
- [ ] AC2 **真实 CLI 正/负对照**：同一测试文件里的真实 CLI 用例实际运行（非 skip），打印并断言：旧 work-dir `<project>/.archguard/refresh/<job>` 的 `query/manifest.json` 至少一个 scope `outsideProjectRoot === true`；新 work-dir `<project>/.archguard-staging-<job>` 的 manifest 中 `outsideProjectRoot === true` 的 scope 数为 0，且每个 scope 的 sources 都在 `path.resolve(projectPath)` 内。完成记录贴两份 manifest 的 scopes 片段与计数。
- [ ] AC3 **端到端作业不再发布坏 manifest**：用 `createArchguardRefreshJob`（真实 spawn、duplicates 桩）对临时项目跑一次 `start()` → `succeeded`，读取被 `installStagedQuery` 换入的 live `.archguard/query/manifest.json`，断言无 true flag；同时断言本次 spawn 的 `--work-dir` 父目录是 projectPath。完成记录贴 job 状态、argv 与发布 manifest 片段。
- [ ] AC4 **ignore 规则生效**：`git check-ignore -v .archguard-staging-probe` 命中 `.gitignore` 的新规则；`mkdir .archguard-staging-probe && git status --porcelain | grep -c '.archguard-staging-probe'` 为 0（随后删除该目录）。完成记录贴命令输出。
- [ ] AC5 **相邻判据与类型检查**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/architecture/tests/refreshRoutes.test.ts server/modules/architecture/tests/refresh-duplicates.test.ts` exit 0；`npm run typecheck` exit 0。完成记录贴 tests/pass/fail 与 typecheck 退出码。
- [ ] AC6 **范围与契约不变**：`node --no-warnings <quay>/scripts/dist/anti-drift-touches-check.js --task architecture-refresh-staging-project-root --worktree <worktree> --merge-target develop` 打印 `ANTI-DRIFT OK`；`git diff --name-only develop...HEAD` 只含 Touches 内文件；`server/modules/architecture/scope-hygiene.ts` 与 `server/modules/architecture/tests/architecture-routes.test.ts` 不在 diff 中。完成记录贴命令输出与文件清单。

## DoD

真实落地（不是「文件改了就算」）：在交付树合并最新 develop 后，对主检出执行一次真实刷新（运行中的实例触发，或直接用真实 spawn 的 `createArchguardRefreshJob`），刷新前备份 `.archguard/query`；刷新 `succeeded` 后：

(a) 贴出 `.archguard/query/manifest.json` 的 scopes 逐项 `outsideProjectRoot` 读数（必须没有 true）与每个 scope 的 `sources`；
(b) 用服务端同一 `mergeScopesWithHygiene` 对发布后的真实 manifest 合并，贴 merged files / entities（应 >0）以及 `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx` 可解析的读数；
(c) 在浏览器打开一个提到该文件的真实会话的 Architecture 标签，贴出不再出现 “No nodes to draw…” / “were not found in the analysis cache” 的截图或 DOM 读数，并至少显示一个实体节点；
(d) 贴出 AC1–AC6 的逐条输出；
(e) 若真实刷新失败，必须还原备份并写明失败原因，不得以「测试绿了」代替。

## Touches

- server/modules/architecture/refresh-publish.ts
- server/modules/architecture/tests/refreshJob.test.ts
- .gitignore
- tasks/architecture-refresh-staging-project-root.md
