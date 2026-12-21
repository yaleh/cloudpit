---
id: gap-release-screenshot-state-path-constraints
title: 截图 state 路径约束文档化与通用脱敏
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

docs-demo 的 state 路径不得含 `/home/`、操作员登录名或真实项目名，也不得位于 /tmp 下：`classifyEphemeralProjectPath`（`server/shared/utils/workspace.ts:147`）会把这类项目放进 Temporary 分组，home-overview 的侧栏标记因而消失。这些约束没有任何文档，今天靠反复试错才找到。

Proposal：在 `docs/development/docs.md` 与 `docs/user/screenshots.md` 记录约束与推荐路径；并在 capture-screenshots 的 forbidden 扫描之前对 `options.stateDir`/`worktree` 做通用脱敏（替换为 `/work/state` 并记录），使管线不再对路径敏感。

<!-- dedup-ref --> 机制去重：`gap-ac178-positive-control-temporary-group-hides-workspace`（done）是 e2e fixture 目录缺失，不是截图 state 路径文档/脱敏；开放集合无此机制。独立立案。

## Plan

1. 文档化约束：不得含 `/home/`、登录名、live 项目名；不得在 /tmp（引用 classifyEphemeralProjectPath 的 Temporary 分组后果）；给出推荐路径（如 `/run/user/<uid>/…` 或 `/work/…`）。
2. `scripts/docs/capture-screenshots.mjs`：在 forbidden 扫描前把 `options.stateDir`/`worktree` 的绝对路径脱敏为 `/work/state`，记录替换（manifest/日志）。
3. 测试：`scripts/docs-check.test.mjs` 增加负控/正控，证明脱敏后同一 state 路径不再命中 forbidden，而未脱敏副本命中。
4. `scripts/docs/capture-state.mjs`：如涉及路径重写，保持与脱敏一致，不写死真实 HOME。

## AC

- [x] AC1 `docs/development/docs.md` 与 `docs/user/screenshots.md` 均含 state 路径三条约束（`/home/`、登录名/live 项目名、/tmp 的 Temporary-group 后果）与一个推荐路径；`grep` 可查。
- [x] AC2 `node --test scripts/docs-check.test.mjs` 退出 0，含脱敏正控：`options.stateDir` 为 `/run/user/1004/…` 时 forbidden 扫描不再命中该路径，而同一输入未脱敏的副本命中（负控）。
- [x] AC3 manifest 或采集日志记录脱敏替换（`/work/state`），不丢真实读数映射。
- [x] AC4 `node scripts/docs-check.mjs --scope screenshots` 退出 0；`npm run typecheck`（scripts tsconfig）退出 0。

## DoD

文档写入两条目标文档；用一份真实 state 路径跑 forbidden 扫描：脱敏前命中、脱敏后放行，读数与替换记录写入 Evidence；docs-check 与 typecheck 真实退出 0。

## Evidence

- AC1（两条目标文档）：`docs/development/docs.md` 新增 `### State path constraints`，`docs/user/screenshots.md` 在 “Reproducing a capture” 下新增同款段落；两者各含 `/home/`、登录名/live 项目名（`claudecodeui`）、`/tmp` 的 Temporary-group 后果（引用 `classifyEphemeralProjectPath`，`server/shared/utils/workspace.ts`）与推荐路径 `/run/user/<uid>/docs-demo/state`（或 `/work/docs-demo/state`）。`grep -c '/home/\|/tmp\|classifyEphemeralProjectPath\|/run/user/<uid>\|/work/state'` 对两文件各返回 11。
- AC2（脱敏正/负控）：`node --test scripts/docs-check.test.mjs` → 10/10 pass（含新增 `redaction turns a real state path clean while the un-redacted copy hits`）。负控：未脱敏页面 `cwd: /run/user/1004/docs-demo/state/projects` + `worktree: /data/home/yale/work/claudecodeui` 命中 `home-directory`；正控：`redactStatePaths(page,[stateDir,worktree]).text` 再扫描为空 `[]`，`replacements` 为 `[[stateDir,'/work/state',1],[worktree,'/work/state',1]]`（已 sort）。
- AC3（替换记录）：`scripts/docs/capture-screenshots.mjs` 在 forbidden 扫描前调用 `redactStatePaths(text,[options.stateDir, options.root])`，把 `redactions` 写入 manifest 条目的 `forbiddenScan.redactions`（`{from,to:'/work/state',count}`）并写一行 `[capture] <slug>: redacted …` 采集日志；真实读数→脱敏映射保留。
- AC4（门禁）：`node scripts/docs-check.mjs --scope screenshots` → `docs-check screenshots: ok (16 entries, files, readings and gallery)`，exit 0；`npm run typecheck`（root→server→scripts 三份 tsconfig）exit 0。
- 真实 state 路径读数（DoD）：stateDir=`/data/home/yale/work/claudecodeui-worktrees/gap-release-screenshot-state-path-constraints/tmp/docs-demo/state`，页面含 cwd+transcript 虚线目录名+worktree；脱敏前命中 `home-directory×2, operator-login×3, live-project-claudecodeui×3, absolute-path×2`，脱敏后 `[]`，替换 3 条（stateDir、虚线 stateDir、worktree）全部 → `/work/state`。

## ADR-007 暗轴

该轴仍暗,理由:本任务只落地截图 state 路径的文档与通用脱敏，不测量 archguard L_D/L_G 依赖/架构轴

## Touches

- tasks/gap-release-screenshot-state-path-constraints.md
- docs/development/docs.md
- docs/user/screenshots.md
- scripts/docs/capture-screenshots.mjs
- scripts/docs/capture-state.mjs
- scripts/docs-check.test.mjs
- scripts/docs/manifest.mjs
