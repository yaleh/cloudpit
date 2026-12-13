---
id: gap-ac356-replay-fixture-missing-dir-temporary-group
title: 回放 spec 的 fixture workspace 未落盘、被侧栏 Temporary 组折叠：beforeAll 等不到项目行导致整份
  exit 1（AC-356 收口）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-356
---
## Proposal

### 问题（直接复跑读数，不是账本尾巴）

AC-356 在 2026-12-13T13:19:44Z 的 frozen recheck 失败（exit 1，duration 75.2s，load1 48.86）；本会话于同日 13:2xZ 用 criterion 原命令直接复跑，**仍确定性 exit 1**。失败不在回放断言，而在 `beforeAll` 里等 fixture 项目行：

```
TimeoutError: locator.waitFor: Timeout 30000ms exceeded.
waiting for getByRole('button', { name: /^voice-realtime-workspace/ }).first() to be visible
  at revealSession (e2e/voice-realtime-segmented-replay-20261012.spec.ts:224:41)
  at e2e/voice-realtime-segmented-replay-20261012.spec.ts:965:11
1 failed ... 18 did not run
```

Playwright 的页面快照（`error-context.md`）里，侧栏普通项目行都在，另有一个折叠的 `button "Temporary 1 · 1 missing on disk"`；`voice-realtime-workspace` 没有任何可见行。

### 机制

- 这份 spec 的 fixture workspace 是 `<QUAY_E2E_DEBUG_AGENT_HOME>/voice-realtime-workspace`，但 `armScenario()`（走 `/api/debug-agent/scenarios`）只把 transcript 写进 `<fixtureHome>/.claude/projects/<encoded-path>/`，**从不创建 workspace 目录本身**；复跑后的临时目录里确认 `debug-agent-home/` 只有 `.claude/`，没有 `voice-realtime-workspace/`。
- 2026-12-13 20:50 +0800（≈13:08Z）的 `d5c2fae0c feat(cleanup): temporary project group, cleanup center, …` 给 `/api/projects` 增加了 `ephemeralKind` / `dirMissing`，侧栏把 `dirMissing === true` 的项目折进默认收起的 Temporary 组（`src/modules/sidebar/projects/SidebarProjectList.tsx` + `TemporaryProjectsGroup.tsx`，`defaultExpanded = false`）。因此行不再渲染，`projectRow(...).waitFor({state:'visible'})` 必超时，`beforeAll` 抛错，后面 18 条腿一律 `did not run`。
- 时间线互相印证：13:13:23Z 的 AC-356 gate 仍是 pass（该 feature 尚未进入主检出树）；13:15:48Z 主检出 HEAD 到 `a164a337c`（含 cleanup feature 的合并）；13:19:44Z 第一次 recheck 即 fail。
- 上一张收口任务 `gap-live-voice-segmented-replay-closure`（done，2026-10-13，19 passed）没有预料到项目列表后续的 temporary-group 语义。它验证的是「当时整份 spec 在 develop 上绿」，而 AC-356 criterion 是每轮整份复跑的集成读数：产品侧后续任何会让 fixture 项目行消失的变更都能把它重新打红。这正是一次「修复没有撑住」，需要在 fixture 侧补上真实目录。

### 修复方向（fixture 侧，不改产品语义）

在该 spec 的 `beforeAll` 中、`armScenario()` 之前对 `workspacePath` 执行 `mkdirSync(workspacePath, { recursive: true })`（`mkdirSync` 已在 spec 顶部 import），让 fixture 项目在盘上真实存在、`dirMissing === false`，行回到普通项目列表。

不要用「展开 Temporary 组」或放松 `revealSession` 的等待来换绿：那会把「缺盘项目默认折叠」这一产品语义变成回放的前置。也不要在本任务里顺手改兄弟 voice spec（`voice-realtime-scripted-scenarios.spec.ts` 等用同一 pattern）；它们各自的 AC 由各自 gap 任务收口，并发改同一批文件会撞车。

<!-- dedup-ref --> 与已 done 的 `gap-temporary-projects-cleanup-center`（引入 `dirMissing`/Temporary 组的机制）不是重复：那条是产品能力，本条是该能力落地后暴露的 e2e fixture 回归；与本 spec 最近的 `gap-live-voice-segmented-replay-closure`（done，顶层 goal_ac 同是 AC-356）是同一 AC 的前一轮收口，按 gap-filing 规则新立一条。查重：无 todo/ready/needs-human 任务声明 `goal_ac: AC-356`；`task-granularity-advice --touches e2e/voice-realtime-segmented-replay-20261012.spec.ts` 返回 `peers: []`。

## AC

- [x] AC1（取假形态，证明修复真的承重）：在修复版上临时删掉新建目录的那行 `mkdirSync(workspacePath, …)`（或把它指向一个不存在的子目录），用 criterion 原命令整份运行必须以同一 `revealSession` 30s 超时 exit 非 0；恢复后复绿。记录两次读数（exit code + 失败行）。
- [x] AC2：`f=e2e/voice-realtime-segmented-replay-20261012.spec.ts; [ -f "$f" ] && ! grep -qE "test\.(fail|fixme|skip)\(|expectKnownDefect\(" "$f"` 退出 0（期望失败/跳过腿计数为 0）。
- [x] AC3：spec 的 `beforeAll` 在 `armScenario()` 之前对 fixture workspace 执行 `mkdirSync(..., { recursive: true })`，且有一条机械读数证明该目录在页面首次导航前存在（例如 `expect(existsSync(workspacePath)).toBe(true)` 的断言，或运行日志/`ls` 读数）；目录创建不得晚于 arming。
- [x] AC4：`DASHSCOPE_API_KEY= npx playwright test e2e/voice-realtime-segmented-replay-20261012.spec.ts --workers=1` 在当前代码上退出 0，`19 passed`；连续跑两次，逐用例 pass 列表一致。
- [x] AC5：本任务对 develop 的 diff（`git diff --stat develop...HEAD`）只含 `e2e/voice-realtime-segmented-replay-20261012.spec.ts` 与本任务文件；不改 `src/`、`server/`、`playwright.config.ts`，也不改兄弟 spec。

## DoD

在当前代码上实际整份运行 criterion 两次，均 exit 0（19 passed），并把以下读数写进 Notes：修复前 `1 failed / 18 did not run` 的失败行与页面快照里的 `Temporary 1 · 1 missing on disk`；修复后两次运行的尾部、逐用例 pass 列表、`grep` 计数与退出码；AC1 的假形态读数。落地判据是「spec 无任何期望失败/跳过标注，且整份运行退出 0」，不是「目录存在」或「文件存在」。

## Touches

- e2e/voice-realtime-segmented-replay-20261012.spec.ts
- tasks/gap-ac356-replay-fixture-missing-dir-temporary-group.md

## Notes

立案：gap-filing agent 2026-12-13（GOAL-043 / AC-356，driver frozen recheck 判 `confirmed-failing`，cause `still-false`）。

直接读数：
- 2026-12-13T13:19:44.840Z gate fail，treeSha `dcf76537f30e`，headSha `a164a337c8df`，duration 75201ms，load1 48.86。
- 本会话复跑：`DASHSCOPE_API_KEY= npx playwright test e2e/voice-realtime-segmented-replay-20261012.spec.ts --workers=1` → exit 1；`revealSession` :224 的 `projectRow(...).waitFor` 30s 超时；快照含 `Temporary 1 · 1 missing on disk`。
- 失败 run 的 fixture：`<dataDir>/debug-agent-home/` 下只有 `.claude/projects/<encoded voice-realtime-workspace>/` 的 jsonl，没有 `voice-realtime-workspace/` 目录。
- 引入机制：`d5c2fae0c`（2026-12-13 20:50:53 +0800）。

### 落地读数（2026-12-13，implementation session）

修复：`beforeAll` 中在 `armScenario()` 之前 `mkdirSync(workspacePath, { recursive: true })`，并打印 `[replay] fixture workspace exists before arming: <existsSync>` 作为排序读数。

- AC1 假形态（临时注释掉 mkdirSync，其余不变）：criterion 原命令整份运行 → **exit 1**；`TimeoutError: locator.waitFor: Timeout 30000ms exceeded`，`waiting for getByRole('button', { name: /^voice-realtime-workspace/ }).first() to be visible`；失败行 `at revealSession (...spec.ts:224:41)` ← `at ...spec.ts:976:11`；`1 failed / 18 did not run`；该 run 的 `error-context.md` 含 `button "Temporary 1 · 1 missing on disk"`，且 `<dataDir>/debug-agent-home/` 下无 `voice-realtime-workspace/`。恢复 mkdirSync 后复绿（下）。
- AC2：`[ -f "$f" ] && ! grep -qE "test\.(fail|fixme|skip)\(|expectKnownDefect\(" "$f"` → exit **0**（期望失败/跳过腿 0 条）。
- AC3：整份运行输出含 `[replay] fixture workspace exists before arming: true`；代码位置在 `armScenario()` 之前、首次 `page.goto('/')` 之前，故目录创建早于 arming 与首次导航。
- AC4：修复后连续两次运行 criterion → run2 exit **0**、run3 exit **0**，均 `19 passed (1.0m)`；逐用例 pass 列表（去耗时）diff 无差异，19 条一致。
- AC5：`git diff --stat develop...HEAD` → `e2e/voice-realtime-segmented-replay-20261012.spec.ts | 11 +++++++++++`；本任务文件经 task_write 落地；未改 `src/`、`server/`、`playwright.config.ts`、兄弟 spec。
- worker-driver `--verify-run`：`reason=no-scoped-command-declared`；`--verify-rerun`：`verify-state-missing`（均为声明的空门，非失败）。
- ADR-007 dark axis：

该轴仍暗,理由:纯 e2e fixture 目录创建修复，未改 src/server 分层依赖，L_D/L_G 无变化。
