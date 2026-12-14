---
id: gap-ac345-intent-control-fixture-workspace-mkdir
title: AC-345 判据启动红：voice-realtime-intent-control.spec.ts 的 fixture workspace 从未
  mkdir，d5c2fae0c 的 Temporary 折叠组把 dirMissing 行藏起 ⇒ beforeAll 60s 超时、project row
  永不 visible、7 用例 did not run——补 mkdirSync + 排序读数
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-345
---
## Proposal

**判据（AC-345 的 criterion，逐字）：** `f=e2e/voice-realtime-intent-control.spec.ts; [ -f "$f" ] || { echo "缺判据文件：$f" >&2; exit 1; }; DASHSCOPE_API_KEY= npx playwright test "$f"`

**当前读数（本轮直接测量，不是台账尾巴）：判据为假。** gate event 逐字：`id 10956bd9-f0ec-4605-bbbd-62b5fb36111d`、`item_id AC-345`、`gate goal`、`actor goal-cli`、`verdict fail`、`timestamp 2026-12-14T13:23:47.644Z`、`payload.treeSha e250e514eb801175c3d1f1a7c80c07e000fccf0b`（= 当前 HEAD `4f171db36` 的树）、`evaluationRoot /data/home/yale/work/claudecodeui`。退出 1，逐字 `1 failed e2e/voice-realtime-intent-control.spec.ts:989:3 › voice realtime intent control › sentences spoken during a run stay visible one by one, the bar depth is read from the party that owns it, and the correction lands ahead of what followed it` / `7 did not run`。

该轮 e2e 工件目录 `~/.cache/quay-e2e-tmp/quay-e2e-HRdm5x/`（mtime `2026-12-14 21:23:46 +0800`，与 gate event 同刻）：

- `test-results/.last-run.json` 记 failed；`test-results/` 只有**一个**失败目录 `voice-realtime-intent-cont-cf03e-s-ahead-of-what-followed-it/`（`error-context.md` + `trace.zip`）。`test.describe.configure({ mode: 'serial', timeout: 120_000 })`（`:860`）把一次 beforeAll 失败级联成「其余 7 条 did not run」——真实红只有 beforeAll 一处，别去追那 7 条。
- `error-context.md` 逐字：
  - `"beforeAll" hook timeout of 60000ms exceeded.`
  - `Error: locator.waitFor: Target page, context or browser has been closed`
  - `waiting for getByRole('button', { name: /^voice-intent-control-workspace/ }).first() to be visible`
- `ls -ld ~/.cache/quay-e2e-tmp/quay-e2e-HRdm5x/voice-intent-control-workspace` → `No such file or directory`；但 transcript 桶存在：`.../debug-agent-home/.claude/projects/-home-yale--cache-quay-e2e-tmp-quay-e2e-HRdm5x-debug-agent-home-voice-intent-control-workspace/`。

### 机制：fixture workspace 目录从未被创建

- `beforeAll` 在 `e2e/voice-realtime-intent-control.spec.ts:886` 把 workspace 定为 `path.join(fixtureHome, 'voice-intent-control-workspace')`，随后 `:930` 直接 `armScenario(api, workspacePath, SCENARIO)`，**从不创建该目录**；`grep -n "mkdirSync\|existsSync" e2e/voice-realtime-intent-control.spec.ts` **无输出**。
- `armScenario()` 打 `POST /api/debug-agent/scenarios`；debug agent 只 `fs.mkdirSync(path.dirname(filePath), { recursive: true })` 写 transcript 桶（`server/modules/debug-agent/debug-agent.runtime.ts:481,487`），**不创建 `projectPath` 本身**。
- `/api/projects` 对每个项目路径 stat 一次并计算 `dirMissing`（`server/modules/projects/services/projects-with-sessions-fetch.service.ts:306,347`；缺失时 `?? true`）。本 run 目录里该 workspace 不存在 ⇒ 该行 `dirMissing: true`。
- 自 `d5c2fae0c`（2026-12-13 20:50:53 +0800 = 12:50:53Z，`feat(cleanup): temporary project group, cleanup center, bulk session maintenance, sync exclusions`）起，`src/modules/sidebar/projects/SidebarProjectList.tsx:69-76` 把 `dirMissing === true` 的行路由进 `temporaryProjects`，由 `TemporaryProjectsGroup` 渲染，而该组**默认折叠**（`TemporaryProjectsGroup.tsx:31` 注释与 `defaultExpanded = false`）。
- `beforeAll` 的 `projectRow(page, workspaceName).waitFor({ state: 'visible', timeout: 25_000 })`（`:934-937`）+ 一次 `page.reload()` + `revealSession` 的 30s（`:355`）合起来越过 hook 的 60s 默认预算 ⇒ 页面被关闭、序列模式把其余 7 条标成 did not run。**红在启动守卫，不在任何产品断言。**

### 为什么此前的修复没兜住

AC-345 上一次 pass 在 `2026-12-13T08:01:49.291Z`（tree `83eb2eebf6b0b151ea80e3e1f43b52f78ee92848`，gate event `783adef2-…`），**早于** `d5c2fae0c`（12:50:53Z）。该 spec 写在 Temporary 分组之前，依赖 `dirMissing` 行仍渲染在普通项目列表；分组落地后它被藏进默认折叠组。`grep -l '^goal_ac: AC-345' tasks/*.md` 命中 10 份，**status 逐字皆 done**（`gap-live-voice-intent-control-browser-e2e`、`gap-ac345-interleave-extra-silent-queue-push`、`gap-ac345-pending-card-absent-hold-not-engaged`、`gap-ac345-run-ceiling-crossed-under-fanin-suite-load`、`gap-ac345-correction-span-guard-folds-unclaimed-phrase`、`gap-ac345-omission-fill-race-and-loaded-criterion-budget`、`gap-ac345-gate-deadline-below-criterion-wallclock`、`gap-ac345-voice-spec-import-splice-parse-failure`、`gap-ac345-client-root-serves-live-checkout-hmr`、`gap-ac345-intent-control-spec-first-frame-before-listening`）——按规则 done 不是重复，而是更早修法没兜住的证据；它们各自修的是保持/交错/更正/看门狗/import 等不同腿，**没有一条给本 spec 补 workspace mkdir**。同一机制已在兄弟 spec 上收口：`e2e/voice-realtime-composer-embedded.spec.ts:856`、`e2e/voice-realtime-live-session-send.spec.ts:572`、`e2e/resident-ui-layout.spec.ts:1259` 都在 `armScenario()` 前 `mkdirSync(workspace, { recursive: true })` 并打印 `existsSync` 顺序读数；本 spec 被漏掉。

<!-- dedup-ref -->
**去重与粒度（本轮实测）：** `grep -l '^goal_ac: AC-345' tasks/*.md` 命中 10 份全部 done，在飞（todo/ready/needs-human）认领 AC-345 的为 0；同机制的三个在飞任务 `gap-ac173-fixture-workspace-missing-temporary-group`、`gap-ac184-fixture-workspace-missing-dir-hides-project-row`、`gap-ac185-fixture-workspace-missing-temporary-group` 的 `## Touches` 分别是 `e2e/resident-running-view.spec.ts` 与 `e2e/activity-dock-truthful.spec.ts`，**不含本 spec**。合并候选仪器 `node /home/yale/.claude/plugins/cache/quay/quay/0.36.0/scripts/dist/task-granularity-advice.js --touches e2e/voice-realtime-intent-control.spec.ts --json` ⇒ `peers: []`、`mentions: []`、`perFile[0].nLanded: 11` ⇒ **separate**，无合并对象。

### 修法（只动 fixture 启动顺序，不改产品语义）

1. `e2e/voice-realtime-intent-control.spec.ts` 的 `beforeAll` 里，在 `workspacePath = path.join(fixtureHome, 'voice-intent-control-workspace')`（`:886`）之后、第一次 `armScenario(...)`（`:930`）之前加 `fs.mkdirSync(workspacePath, { recursive: true });`（`fs` 已在 `:65` 默认导入），并打印一行 `[e2e] fixture workspace: path=… exists=${fs.existsSync(workspacePath)}` 作为「先于 arming」的顺序证据。
2. 保留 `beforeAll`/`revealSession` 现有的**命名前置**（项目行可见）——未来分组变化仍以命名原因变红，而不是 60s hook 超时；**不要**用「展开 Temporary 组」或读 expandedProjects 换绿。
3. 判据面一字不动：`goals/AC-345-…md` 的 `criterion:` / `expect:` / `timeoutMs`（420000）、8 个 `test(` 声明、所有产品断言、`DASHSCOPE_API_KEY=` 出货命令全不改；不加 `retries` / `repeat-each` / `skip` / `only` / `expect.soft`；不改 `src/**`、`server/**`。
4. 若 mkdir 后暴露出进一步的**真实产品回归**，逐条归因并把对应真实文件补进 `## Touches` 后再实现；不得削弱任何断言。

## AC

- [x] AC1（承重）fixture workspace 在 arming 前存在：`grep -n "mkdirSync(workspacePath, { recursive: true })" e2e/voice-realtime-intent-control.spec.ts` 命中，且其行号小于第一次 `armScenario(api, workspacePath, SCENARIO)` 的行号；判据输出逐字含 `[e2e] fixture workspace: path=… exists=true`；该次 run 的 data dir 里 `test -d .../voice-intent-control-workspace` 为真。
- [x] AC2（承重）判据直跑绿：在最终 HEAD 上逐字执行 `f=e2e/voice-realtime-intent-control.spec.ts; [ -f "$f" ] || { echo "缺判据文件：$f" >&2; exit 1; }; DASHSCOPE_API_KEY= npx playwright test "$f"` 连续 ≥2 次，每次 exit 0 且输出 `8 passed`；逐次登记墙钟、data dir、`exists=true` 行。
- [x] AC3 红先反向读数（承重）：临时注释掉 `mkdirSync` 行、其余不动，同一命令退出 1，红逐字落在 beforeAll 的项目行等待（`beforeAll` hook timeout / `waiting for getByRole('button', { name: /^voice-intent-control-workspace/ })`），不是产品断言；贴出该轮 `error-context.md`，还原后 `git status` 无负控残留。
- [x] AC4 判据未弱化、范围受控：`grep -c "^  test(" e2e/voice-realtime-intent-control.spec.ts` = `8`；新增行匹配 `retries|repeat-each|test\.skip|test\.only|expect\.soft` 的条数为 0；`goals/AC-345-…md` 的 `criterion:` / `expect:` / `timeoutMs` 逐字未改；`git diff` 不含任何被删的产品 `expect(` 行；出货命令逐字未改。
- [x] AC5 零云调用读数仍成立：用例 1 的三条云读数断言（blanked `DASHSCOPE_API_KEY`、upgrade 无 `authorization`、非 loopback 请求仅两条钉住的 chrome hosts、无非 loopback websocket）在绿跑中全部通过。
- [x] AC6 契约面：`npm run lint` exit 0；`npm run typecheck` exit 0；`git diff --name-only $(git merge-base develop HEAD)..HEAD` 全部落在 `## Touches` 内。

## DoD

真实落地：在最终 HEAD 上，逐字出货命令 `DASHSCOPE_API_KEY= npx playwright test e2e/voice-realtime-intent-control.spec.ts` 退出 0 且 `8 passed`（至少一次干净跑，另加一次复跑作稳定性读数），运行工件里 `voice-intent-control-workspace` 在 arming 前已存在于磁盘（`exists=true` 行 + `test -d` 为真）；8 个 case 及其断言、`goals/` 的 `criterion:` / `expect:` / `timeoutMs` 与出货命令一字未改；AC3 的反向红读数已记录；`.quay/gate-events.jsonl` 的 AC-345 尾部重新是 pass，而不是 CURRENTLY FALSE。完成记录贴出该 GateEvent 原文（`timestamp` / `treeSha` / `verdict` / `reason`）、AC1 的 grep 行号、AC2 的逐次直跑读数与墙钟、AC3 的反向原始输出、AC4-AC6 的 diff/typecheck/lint 原文。失败路径：若 mkdir 后判据仍不能稳定 exit 0，逐条归因每个剩余红，把对应真实文件补进 `## Touches` 后继续；不得用放宽等待/断言换绿。

## Touches

- `e2e/voice-realtime-intent-control.spec.ts`（`beforeAll` 在 `armScenario` 前 mkdir `workspacePath` 并打印存在性；8 个用例与断言不动）
- `tasks/gap-ac345-intent-control-fixture-workspace-mkdir.md`（自触）

## Evidence

Implementation commit `87a0c5f43`; pre-merge develop merged cleanly ⇒ final HEAD `35125144c6b7c6417f35a32065102209cd6df408`.

ADR-007 dark axis, measured (not prose):

- L_D git numstat against merge-base: addedLines=9 deletedLines=0 files=1

- AC1: `grep -n` on final HEAD reads `893:    fs.mkdirSync(workspacePath, { recursive: true });` and `939:    const seeded = await armScenario(api, workspacePath, SCENARIO);` (893 < 939). Green run prints `[e2e] fixture workspace: path=/home/yale/.cache/quay-e2e-tmp/quay-e2e-LQfeWF/debug-agent-home/voice-intent-control-workspace exists=true`; `test -d` true for data dirs `quay-e2e-GdHcNK`, `quay-e2e-baG7ox`, `quay-e2e-KoL1fk`, `quay-e2e-LQfeWF`, `quay-e2e-58ngTK`.
- AC2 (final HEAD `35125144c`, consecutive runs, verbatim shipping command):
  - run 1: data-dir=`/home/yale/.cache/quay-e2e-tmp/quay-e2e-LQfeWF`, wall=1.7m, `8 passed`, `exists=true`, exit 0.
  - run 2: data-dir=`/home/yale/.cache/quay-e2e-tmp/quay-e2e-58ngTK`, wall=1.6m, `8 passed`, `exists=true`, exit 0.
  - (pre-merge HEAD `87a0c5f43`: `quay-e2e-GdHcNK` 1.6m 8 passed; `quay-e2e-baG7ox` 1.6m 8 passed; `quay-e2e-KoL1fk` 1.6m 8 passed.)
- AC3 negative control (only the `mkdirSync` line commented out, everything else untouched), same command exit 1, verbatim:
  - `"beforeAll" hook timeout of 60000ms exceeded.`
  - `Error: locator.waitFor: Target page, context or browser has been closed` / `waiting for getByRole('button', { name: /^voice-intent-control-workspace/ }).first() to be visible`
  - `1 failed` / `7 did not run`; data-dir `quay-e2e-SsmIfw`, `exists=false`; `test-results/voice-realtime-intent-cont-cf03e-s-ahead-of-what-followed-it/error-context.md` carries both lines above. Restored: `git status --porcelain` empty.
- AC4: `grep -c "^  test("` = 8; added lines matching `retries|repeat-each|test\.skip|test\.only|expect\.soft` = 0; `goals/` untouched; no deleted `expect(` line; shipping command unchanged.
- AC5: green generic run prints `cloud.dialed=1 cloud.strayHosts=[] cloud.webSockets=[]` with `DASHSCOPE_API_KEY=` blanked; case 1 assertions all passed.
- AC6: `npm run lint` exit 0 (warnings only, pre-existing); `npm run typecheck` exit 0; `git diff --name-only $(git merge-base develop HEAD)..HEAD` = `e2e/voice-realtime-intent-control.spec.ts` only; `anti-drift-touches-check` ⇒ `ANTI-DRIFT OK … all within declared Touches`; `worker-driver --verify-run` ⇒ `not-evaluated / no-scoped-command-declared` (no scoped command declared for this task, as expected).
