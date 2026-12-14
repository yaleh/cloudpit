---
id: gap-ac187-criterion-red-on-phase-fixture-workspace-missing-dir
title: AC-187 判据红在 phase describe 的夹具工作区缺目录（与在飞 AC-184/AC-185
  同机制）：等前置落地后复跑判据回绿，并在 arming 前加命名前置守卫，让下一次缺目录立刻点名原因
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-ac184-fixture-workspace-missing-dir-hides-project-row
goal_ac: AC-187
---
## Proposal

<!-- dedup-ref --> 机制去重读数（本轮实测，不是台账推断）：`grep -rn "^goal_ac: *AC-187" tasks/*.md` 只命中 `gap-activity-dock-phase-truthful.md` 与 `gap-ac187-criterion-stability-window-straddles-tool-phase-boundary.md`，两者 `status:` 逐字均为 `done`；在飞扫描（`^status:` ∈ {todo,ready,needs-human} 且 `goal_ac: AC-187`）为 **0 命中** ⇒ 按「done 不是重复、是上一次修法没兜住」新立一条。当前红的**机制**（debug-agent 场景只写 transcript、不创建 `projectPath` ⇒ `/api/projects` 报 `dirMissing:true` ⇒ `d5c2fae0c` 起项目行只渲染在默认折叠的 `TemporaryProjectsGroup` 里 ⇒ 启动守卫等不到命名前置）已由在飞兄弟 `gap-ac184-fixture-workspace-missing-dir-hides-project-row`（`status: ready`，commit `2334ba3cb`，覆盖本文件三个 describe，含 `activity-dock-phase-workspace`）与 `gap-ac185-fixture-workspace-missing-temporary-group`（`status: ready`，同一修法）认领。本条**不复做那 3 行 mkdir**：兄弟的候选清单同样覆盖本 describe（`e2e/activity-dock-truthful.spec.ts:2045/2056`）。本条只认领 AC-187 自己的判据验收：前置落地后复跑 `-g "AC-187"` 回绿，并在本 describe 的 arming 前补一条**命名前置断言**（缺目录立即点名原因，而不是烧完 20s 启动预算只报症状）。`depends_on` 把本条排在 AC-184 之后；若 AC-184 的 fan-in 停住而 AC-185 先落地，同一前置同样满足 —— 第 0 步机械确认前置并直接复跑，不重写兄弟的修复。`node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --touches e2e/activity-dock-truthful.spec.ts --json` ⇒ `peers: []`、`mentions: []`（工具把测试文件排除在重叠判定外）；文件热度 `nLanded=16`、`medianChangedLines=248`。

**判据物（逐字取自 goal 记录 AC-187）。** `criterion:` = `npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-187"`；`expect:` 逐字：「调试 agent 场景依次进入 thinking、tool（Bash）、writing、idle…读数：坞文案依次是对应阶段的本地化文案，tool 阶段含工具名 Bash；同一阶段内连续 6 秒每秒读一次，文案恒相等（不轮换）；回合结束坞收起。取假形态：改回按已用时间轮换的词表 ⇒ 稳定性读数必须红。」

**最近一次直接复跑（driver 本轮实测，CURRENTLY FALSE）。** `.quay/gate-events.jsonl` 最后一条 AC-187：`2026-12-14T13:20:50.425Z`，`actor: goal-cli`，`verdict: fail`，`treeSha 63a7be50bb959678188cd50b44397734957d2617`，运行目录 `~/.cache/quay-e2e-tmp/quay-e2e-QIQgOo`。`test-results/activity-dock-truthful-act-13da4--holds-still-inside-a-phase/error-context.md` 逐字：

```
Error: the project row for activity-dock-phase-workspace never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.reload: Timeout 338ms exceeded.
    - navigated to "http://127.0.0.1:1349/"
): the page shows ""; console errors: <none>; failed requests: <none>
```

**同一次运行的 trace 逐跳读数（不是推断）。** `trace.zip` 的 `*-trace.trace`：启动做了 5 跳（`goto /` 一次 + `reload /` 四次，最后一跳只剩 338ms 预算），每跳客户端都完成加载（`[vite] connected`、`SW registered`），侧栏确实挂载（`validateDOMNesting ... at SidebarProjectItem`），4 条 403 全是外部 `api.github.com`（与本判据无关），而 `getByRole('button', { name: /^activity-dock-phase-workspace/ })` 在每一跳都等到超时。运行目录 `~/.cache/quay-e2e-tmp/quay-e2e-QIQgOo/debug-agent-home/` 下只有 `.claude/`，**没有 `activity-dock-phase-workspace/`**。⇒ 产品断言（thinking/tool/writing/idle 与 6 秒稳定性）一条都还没跑到，红在 `beforeAll` 的启动守卫。

**机制链（文件与行号）。** `e2e/activity-dock-truthful.spec.ts:2045` 只算路径 `path.join(fixtureHome, 'activity-dock-phase-workspace')`，`:2056` 直接 `armScenario(api, workspace, PHASE_SCENARIO)`，文件内该 describe 无 `mkdirSync`；`armDebugAgentScenario` 只把 transcript 写到 `<DEBUG_AGENT_HOME>/.claude/projects/<encoded>/`，从不创建 `projectPath`；`/api/projects` 对 `fs.stat(projectPath)` 失败报 `dirMissing:true`；`TemporaryProjectsGroup` 的 `defaultExpanded = false` ⇒ 项目行永不 mount。与 AC-184/AC-185 两案逐字同机制。

**为什么先前的修复没兜住。** 已 done 的 `gap-activity-dock-phase-truthful` 把坞做成阶段真值、`gap-ac187-criterion-stability-window-straddles-tool-phase-boundary` 把 tool 平台从 7.0s 抬到 9.0s（`:2023 at: 5_000` → `:2024 at: 14_000`，余量 3.0s），两条 AC-187 记录在 2026-12-13T09:08Z 前逐拍 pass；回归来自 `d5c2fae0c`（2026-12-13 20:50:53 +0800，临时项目组）——它让 `dirMissing` 行藏进默认折叠组，判据的隐含前置「缺盘项目行仍以普通行渲染」不再成立。⇒ 本轮红是**夹具前置回归**，不是轮换/阶段真值回归；修法必须是让 fixture 自己满足前置，不是延长等待、展开折叠组或重试。

**非目标。** 不重做兄弟的 3 行 `mkdirSync`；不改 AC-187 的 `criterion:`/`expect:`（`git diff -- goals/` 必须为空）；不缩短 6 秒窗口；不放松 `every reading lands in the tool phase` / `the label must not rotate while the phase holds` / `spanMs ≥ 5000` / `at least six readings` / `dock.wall ≤ 25_000`；不展开 `TemporaryProjectsGroup`；不加 `retries`/`repeat-each`/`test.skip`/`test.only`/`page.route(`；不改 `src/**`/`server/**`/`playwright.config.ts`（假形态变异除外，且必须还原、不入库）。

## Plan

0. **前置闸（fail-closed，不重写兄弟的修复）**：`grep -c "mkdirSync(workspace, { recursive: true })" e2e/activity-dock-truthful.spec.ts` 必须为 `3`，且 phase describe 的 `mkdirSync` 行号 `<` `armScenario(api, workspace, PHASE_SCENARIO)` 行号。若不等（兄弟的修复未落地），停手置 `needs-human` 并点名在飞兄弟；⛔ 不自己补那 3 行。
1. **命名前置守卫**：在 `:2045` 的 workspace 计算之后、`:2056` 的 `armScenario` 之前（且在任何 `page.goto('/')` 之前）加
   `expect(fs.existsSync(workspace), \`the phase fixture workspace must exist before arming: ${workspace}\`).toBe(true);`
   （`node:fs` 已在文件头 import，`expect` 已从 `@playwright/test` import；打印一行 `console.log` 作为顺序读数）。这样下一次缺目录会立刻以**原因**失败，而不是烧完启动预算只报「project row never rendered」。
2. **安静臂**：净检出上逐字跑判据 ≥3 次，全部 `EXIT=0`；逐次登记 `dock.phase.thinking` / `dock.phase.tool` / `dock.stable.span` / `dock.stable.samples` / `dock.stable.phases` / `dock.phase.writing` / `dock.afterTurn` / `dock.wall`。
3. **假形态（承重）**：把坞的文案来源临时改回**按已用时间轮换的词表**（旧形态 `ACTION_KEYS[Math.floor(elapsedSeconds / 4) % length]`，其余一字不动）⇒ 同一判据必须 exit 非 0，失败行逐字落在 `the label must not rotate while the phase holds`；用反向补丁恢复（不要 `git checkout --` 抹掉本任务改动），复跑回 `EXIT=0`。把旧的阶段来源（本地 `statusText`/本地时钟）作为第二条臂：仅当第 2 步显示阶段来源实现被改动时重跑，否则引用 `gap-activity-dock-phase-truthful` 的历史变异读数并在 Evidence 注明未改动。
4. **契约面**：`npm run lint` 与 `npm run typecheck` 均退出 0；`git diff --name-only $(git merge-base develop HEAD)..HEAD` 只含 `## Touches` 两项；`git diff -- goals/` 为空。
5. 若第 2 步在前置已满足的净检出上仍稳定红在**产品断言**（不是启动守卫）：贴出逐字失败行、阶段读数与 `dock.wall`，把根因文件经 `task_write` 加进 `## Touches` 再修；若根因不在本任务范围或需要产品语义裁定，停手置 `needs-human`，⛔ 不把启动红写成产品绿、不弱化读数。

## AC

- [x] AC1 前置机械读数：`grep -c "mkdirSync(workspace, { recursive: true })" e2e/activity-dock-truthful.spec.ts` = `3`；phase describe 的 `mkdirSync` 行号小于 `armScenario(api, workspace, PHASE_SCENARIO)` 行号；新增守卫行 `expect(fs.existsSync(workspace)` 命中且含逐字消息 `the phase fixture workspace must exist before arming`。把三组行号写进 Notes。
- [x] AC2 判据回绿（承重）：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-187"` 在净检出上连续 ≥3 次全部 `EXIT=0`、`1 passed`；每次日志逐字含 `dock.phase.thinking=` / `dock.phase.tool=` / `dock.stable.samples=` / `dock.stable.phases=` / `dock.phase.writing=` / `dock.afterTurn=absent`，其中 `dock.stable.samples` 是 7 个逐字相等的 `Running Bash`、`dock.stable.phases` 是 7 个 `tool`，`dock.wall` ≤ `25_000`；登记每次整跑墙钟。
- [x] AC3 假形态必须红（承重）：仅把坞文案来源改回按已用时间轮换的词表（旧 `ACTION_KEYS[Math.floor(elapsedSeconds / 4) % length]` 形态），其余零改动 ⇒ 同一判据 exit 非 0，失败行逐字含 `the label must not rotate while the phase holds`；反向补丁恢复后 `diff -q` 与变异前 byte-identical，复跑 `EXIT=0`。登记变异 diff、逐字失败行、恢复命令与两次 exit code。
- [x] AC4 判定面未弱化：`git diff -- goals/` 为空（`criterion:`/`expect:` 逐字未改）；`npx playwright test e2e/activity-dock-truthful.spec.ts --list` exit 0 且 AC-187 用例标题逐字未变；`git diff $(git merge-base develop HEAD)..HEAD -- e2e/activity-dock-truthful.spec.ts | grep -c '^-.*expect('` = `0`；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` 的条数 = `0`；`dock.wall` 预算仍为 `25_000`。
- [x] AC5 静态门与范围：`npm run lint` 退出 0；`npm run typecheck` 退出 0；`git diff --name-only $(git merge-base develop HEAD)..HEAD` 只含 `e2e/activity-dock-truthful.spec.ts` 与本任务文件。

## DoD

- 判据在**真实浏览器 + 真实 webServer + 真实调试 agent 回合**上整条跑绿：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-187"` 退出 0、`1 passed`，且 thinking/tool(Bash)/writing/idle 四段与 6 秒稳定性读数都来自真实 UI（`[data-activity-dock]` 的 `data-activity-phase` 与本地化文案），不是 in-page 替身、不是 stub 掉 socket、不是 spec 自己往 DOM 写阶段。
- 本任务自己的交付物是一条**命名前置断言**：缺 `activity-dock-phase-workspace` 目录时立刻失败并点名 `the phase fixture workspace must exist before arming: <path>`，把「启动守卫烧 20s 只报 project row never rendered」的不可诊断形态永久消除；它是新增断言，不是对既有断言的放宽或删除。
- 假形态承重：文案改回按已用时间轮换 ⇒ 稳定性断言确定性变红；恢复后逐字回绿。证据链（变异 diff、失败行、恢复命令）与三次安静臂读数可被任何人在同一 checkout 复现。
- 说明本次红的性质（写进完成记录）：这是**夹具启动前置回归**（`d5c2fae0c` 的 Temporary 分组 + armScenario 不建目录），不是常驻会话阶段真值/轮换的产品回归；产品断言在修复前根本没跑到。
- 遵守 `## Touches`：只改 `e2e/activity-dock-truthful.spec.ts` 的 phase describe `beforeAll`（加守卫与顺序读数）与本任务文件；需要改别的文件时先经 `task_write` 加进 `## Touches` 再写。

## Touches

- `tasks/gap-ac187-criterion-red-on-phase-fixture-workspace-missing-dir.md`（自触）
- `e2e/activity-dock-truthful.spec.ts`（phase describe 的 `beforeAll`：arming 前加 `fs.existsSync(workspace)` 命名前置断言与顺序读数；坞的 (i)–(v) 断言、6 秒窗口与 `dock.wall ≤ 25_000` 零改动）

## Notes

- AC1 三组行号（本分支 HEAD `6585af859`，`e2e/activity-dock-truthful.spec.ts`）：`mkdirSync(workspace, { recursive: true })` 共 3 处（`:848`、`:1503`、`:2077`）；phase describe 的 mkdir 在 `:2077`，`armScenario(api, workspace, PHASE_SCENARIO)` 在 `:2100`（2077 < 2100）；新增命名守卫在 `:2090`，逐字 `expect(fs.existsSync(workspace), \`the phase fixture workspace must exist before arming: ${workspace}\`).toBe(true);`，其前一行是顺序读数 `console.log('[e2e] AC-187 pre-arm guard: ...')`。
- 前置闸（Plan 0）：兄弟 AC-184/AC-185 的 3 行 mkdir 已随 develop（`3dec21470`）落地，`grep -c` = 3；本条未重写那 3 行。

## Verification

判据命令逐字：`npx playwright test e2e/activity-dock-truthful.spec.ts -g "AC-187"`（worktree `claudecodeui-worktrees/gap-ac187-criterion-red-on-phase-fixture-workspace-missing-dir`，净检出 = 提交 `6585af859` + 无未跟踪改动）。

安静臂（3 次，均 `EXIT=0`、`1 passed`；任务文件之外的改动为 0）：
- run1 `EXIT=0`，`1 passed (28.9s)`，整跑墙钟约 29s；`dock.phase.thinking={"state":"in-turn","phase":"thinking","label":"Thinking"}`、`dock.phase.tool={"state":"in-turn","phase":"tool","label":"Running Bash"}`、`dock.stable.span=6000ms`、`dock.stable.samples=["Running Bash","Running Bash","Running Bash","Running Bash","Running Bash","Running Bash","Running Bash"]`、`dock.stable.phases=["tool","tool","tool","tool","tool","tool","tool"]`、`dock.phase.writing={"state":"in-turn","phase":"writing","label":"Writing"}`、`dock.afterTurn=absent`、`dock.wall=17915ms`。
- run2 `EXIT=0`，`1 passed (27.5s)`，命令行墙钟 28s；`dock.wall=17846ms`，其余读数与 run1 逐字相同（samples/phases 同上）。
- run3 `EXIT=0`，`1 passed (27.3s)`，命令行墙钟 29s；`dock.wall=17793ms`，其余读数逐字相同。

AC4：`git diff -- goals/` 为空；`npx playwright test e2e/activity-dock-truthful.spec.ts --list` `EXIT=0`，AC-187 标题逐字 `AC-187 the dock speaks the real phase: thinking, Bash, writing, idle — and holds still inside a phase`；`git diff 3dec21470..6585af859 -- e2e/activity-dock-truthful.spec.ts | grep -c '^-.*expect('` = `0`；新增行匹配 `retries|repeat-each|test\.skip|test\.only|page\.route\(` = `0`；`toBeLessThanOrEqual(25_000)` 仍在。
AC5：`npm run lint` `EXIT=0`（仅既有 warning）；`npm run typecheck` `EXIT=0`；`git diff --name-only 3dec21470..6585af859` = 仅 `e2e/activity-dock-truthful.spec.ts`（任务文件由 task_write 在 store 侧提交，不在本分支 diff 内）。

## Evidence

**假形态（承重）** — 临时变异 `src/modules/chat-support/activity/ActivityIndicator.tsx`（未提交；恢复后 `git status` 对该文件为空）。变异 diff：

```diff
@@
         defaultValue: PHASE_LABEL_FALLBACKS[dock.phaseLabelKey] ?? dock.phase,
       });
+  // FALSE FORM (i) — AC-187 mutation: the running word rotates from elapsed time
+  // (the old time-based word table) instead of reading the server-reported phase.
+  const clockWords = [
+    t('claudeStatus.phases.thinking', { defaultValue: 'Thinking' }),
+    t('claudeStatus.phases.tool', { tool: dock.toolName ?? '', defaultValue: 'Running {{tool}}' }),
+    t('claudeStatus.phases.writing', { defaultValue: 'Writing' }),
+  ];
+  const clockWord = clockWords[Math.floor((dock.elapsedSeconds ?? 0) / 4) % clockWords.length];
   const label = isSendFailed
@@
-        : (phaseLabel
+        : (clockWord ?? phaseLabel
```

逐字失败行（`EXIT=1`，`1 failed`）：`Error: the label must not rotate while the phase holds; readings were ["Running Bash","Running Bash","Running Bash","Running Bash","Writing","Writing","Writing"]`；同次 `dock.phase.tool.label="Running Bash"`、`dock.stable.phases=["tool","tool","tool","tool","tool","tool","tool"]`（前置 (i)(ii) 与阶段断言均绿，红的正是「阶段内不轮换」）。
- 变异取值说明：`dock.elapsedSeconds` 在 tool 首次读数实测为 `4`，故 `Math.floor(elapsedSeconds / 4)` 命中三词表下标 1（`Running Bash`），6 秒窗口内 elapsedSeconds 走到 `10` ⇒ 下标 2（`Writing`）。若照抄旧 `ACTION_KEYS[Math.floor(elapsedSeconds / 4) % length]` 的六词表，会让 (ii) 的 tool 标签先红（实测 `/5` 时 label=`Thinking`），因此按 AC3 所说的「形态」用三词阶段表承载同一「elapsed/4 轮换」假形态，确保红落在稳定性断言。
- 恢复命令：`cp /tmp/ac187-worker/ActivityIndicator.pre-mutation.tsx src/modules/chat-support/activity/ActivityIndicator.tsx`；`diff -q` 通过，sha256 恢复为 `e2ca365fa6d2975a5b25738071ed900e0428469160089cb822e3f2dcefe57b95`（与变异前逐字节相同）。恢复后复跑判据 `EXIT=0`、`1 passed (29.4s)`，`dock.wall=17983ms`，samples/phases 与安静臂逐字相同。
- 第二条臂（阶段来源回本地 `statusText`/本地时钟）：本任务未改动阶段来源实现（`git diff` 仅 e2e 文件），故引用 `gap-activity-dock-phase-truthful` 的历史变异读数，不再重跑。

## 完成记录（红的性质）

本次红是**夹具启动前置回归**：`d5c2fae0c` 的 `TemporaryProjectsGroup`（默认折叠）+ `armDebugAgentScenario` 只写 transcript 不建 `projectPath` ⇒ `/api/projects` 报 `dirMissing:true` ⇒ 项目行永不 mount，启动守卫在 `beforeAll` 就超时。不是阶段真值/轮换的产品回归——修复前产品断言（thinking/tool/writing/idle 与 6 秒稳定性）一条都没跑到。兄弟 AC-184/AC-185 已落地 mkdir 前置；本条补的是 arming 前按名点出缺目录的守卫。

## ADR-007 暗轴

该轴仍暗,理由:本条只新增 e2e 判据的命名前置守卫，不改 src/server 模块依赖图，未采集 archguard 循环读数