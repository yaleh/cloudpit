---
id: gap-ac178-startup-guard-cannot-afford-a-replay
title: AC-178 判据红是启动守卫预算算不过来：e2e/resident-ui-layout.spec.ts 首跳 8s + 首落点 8s > 14s
  deadline ⇒ attempt 2（page.reload）只剩 631ms 死代码；同一代码树直跑 3/3 绿，按 AC-184/228/266
  先例把重放塞进预算，读数一字不动
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-178
---
## Proposal

来源：本轮 gap-filing 的**直接测量**（判据物 + 台账 + 失败跑自己的工件 + 同树直跑 + 判据文件的静态算式），不是台账尾巴，也不是复述 `expect` 文字。

**判据物（逐字取自 `goals/AC-178-已经是常驻的会话-输入区不再显示开启开关与知情提示.md` 的 `criterion:`）**：`npx playwright test e2e/resident-ui-layout.spec.ts -g "composer has no resident switch"`。`expect` 逐字：「已有会话（无论 lifecycleMode 是 resident 还是 per-run）的输入区 `.chat-composer-shell` 内不再出现常驻开关 `[data-resident-enable="true"]`（count=0）；同一次运行里新会话空状态在模型卡片下仍出现同一选择器的开关（count=1，正控制，证明读数不是恒空）。取假形态：composer 仍渲染开关 ⇒ 必须红，且红落在已有会话这一条读数上。」

**台账**：AC-178 `status: achieved`，GOAL-013 已 achieved 不再活且未声明 `long-term: true`，故台账 `gate=goal` 尾部按 CURRENTLY FALSE 交办。`.quay/gate-events.jsonl`（`item_id=AC-178`）最近三拍：pass `2026-12-13T18:50:39.277Z` @tree `1b3d91f39`；fail `2026-12-14T18:04:57.856Z` @tree `1817fda8`（goal-sweep）；fail `2026-12-14T18:08:56.291Z` @tree `30e12bb0`（goal-cli）。两棵失败树之间只差 `tasks/*.md`（`76ec84b53` 与 `8445a2b09` 的树），被测 spec 与源码字节一致。

**失败跑自己的工件（读 trace/error-context，不读台账 `reason` 的截断尾巴）**：`~/.cache/quay-e2e-tmp/quay-e2e-JXl5iF/test-results/resident-ui-layout-composer-has-no-resident-switch/error-context.md` 逐字：`the transcript pane for the resident arm (df2a1f04-…) never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.reload: Timeout 631ms exceeded. Call log: - waiting for navigation until "load" - navigated to "http://127.0.0.1:11577/session/df2a1f04-…"): the page shows "Cloudpit\n\nLoading authentication state…"; console errors: 4 × Failed to load resource: the server responded with a status of 403 ()`。该轮 `server.stderr.log` 18:08:23–18:08:33Z boot、`.last-run.json` `"status":"failed"` 18:08:56Z ⇒ 整跑约 33s，死在启动形态，不是 55s 上限。

**同代码树直跑（静默态，判据命令逐字不改）**：本 checkout 当前树上连续 3 次 `EXIT=0` —— `1 passed (15.9s)` elapsed=15078ms、`1 passed (15.5s)` elapsed=14456ms、`1 passed (13.8s)` elapsed=12390ms；三次的产品读数逐字相同：`resident.composer.switch.count=0`、`resident.page.switch.count=0`、`per-run.composer.switch.count=0`、`per-run.page.switch.count=0`、`empty.page.switch.count=1`。⇒ 产品判定面成立，红是启动形态而非回归。

**机制（判据文件的静态算式，逐字）**：`e2e/resident-ui-layout.spec.ts` 的常数 `STARTUP_PROBE_MS = 8_000`、`NAVIGATION_PROBE_MS = 8_000`、`STARTUP_RELOAD_PROBE_MS = 3_000`、`STARTUP_PROBE_DEADLINE_MS = 14_000`。`navigateBounded` 逐字算：attempt 1 `page.goto(timeout = min(8_000, budget = 14_000) = 8_000)`；若首落点再用满 `STARTUP_PROBE_MS = 8_000`，`budgetMs()` 已被前两者耗尽（8_000 + 8_000 > 14_000），attempt 2 的 `page.reload(timeout = min(8_000, 剩余))` 只能拿到残值 —— 失败跑实测 **631ms**，即「重放」是死代码。它存在的理由正是本仓已见的两类启动扰动：Vite mid-run 重优化推 `full-reload` 换掉文档、宿主 `net::ERR_NETWORK_CHANGED` 打断在途模块；本轮的 auth 状态 cold boot（页面停在 `Loading authentication state…`）同样需要一张新文档，而守卫只留下 631ms。⇒ 触发源（Vite/宿主/auth cold boot）不在本仓可控范围，但响应方式（重放预算算术）在本仓，且算错了。

**为什么上一次的修法没兜住**：`gap-resident-ui-layout-criterion-bounded-boot-guard`（`goal_ac: AC-177`，done）把 `warmClientStartup` + `navigateBounded` 移植进本 spec，方向正确；但它把 deadline 定在 14s 而首跳界仍是 8s、首落点仍是 8s，最坏情形 16s > 14s，attempt 2 结构性不可达。同类已在三份兄弟 spec 上按同一先例修复并落地：`gap-ac184-criterion-startup-guard-cannot-afford-a-replay`（activity-dock-truthful，5/5/3 + deadline 20s，最坏 18s）、`gap-ac266-criterion-startup-guard-cannot-afford-a-replay`（connected-apps-settings）、`gap-ac228-criterion-startup-guard-cannot-afford-a-replay`（access-tokens-settings）——本条只把同一算术修法用到 `e2e/resident-ui-layout.spec.ts`，不发明新机制。

<!-- dedup-ref -->
**机制去重（立案时实测）**：`grep -l '^goal_ac: *AC-178' tasks/*.md` 命中的 6 份全部 `status: done`（`gap-resident-composer-hides-enable-affordance`、`gap-resident-composer-switch-removed-intent-new-session-only`、`gap-ac178-criterion-anchor-retired-by-dock-consolidation`、`gap-ac178-criterion-ledger-red-is-merge-race`、`gap-ac178-new-session-switch-gate-drops-nonmatrix-provider`、`gap-ac178-positive-control-temporary-group-hides-workspace`）；在飞（`todo`/`ready`/`needs-human`）且 `goal_ac: AC-178` 的为 **0** ⇒ 本条不是重复。同机制扫描：`grep -rln 'STARTUP_PROBE_DEADLINE_MS' tasks/*.md` 命中的都是别的 spec 的同类任务（AC-184/228/266/175/177/254/323 等），没有一份认领本 spec 的预算算术。`task-granularity-advice.js --touches e2e/resident-ui-layout.spec.ts --json` → `peers: []`、`mentions: []`，无合并候选。

**修什么（机制级、最小）**：把 `navigateBounded` 的预算改成「首跳即便用满自己的界，仍留得下一次有界重放 + 落点探针」，并让落界时署名记录执行过的每一跳（首跳 / 第 N 次 `page.reload()`）。两个杠杆由实现者按实测取（可并用）：抬 `STARTUP_PROBE_DEADLINE_MS`，或收紧首跳/首落点界以腾出重放预算（AC-184 先例取 `5_000`/`5_000`/`3_000` + deadline `20_000`，最坏 18s ≤ 20s）。常数取值须同时满足：AC-177 的 bounded-failure 读数仍落在本族天花板内、三个用例的正常路径仍 < `55_000`ms。

⛔ 不变式：判据命令不改；⛔ 不动 `playwright.config.ts`（`RUN_CEILING_MS` / `BOOT_CEILING_MS` / `SINGLE_SPEC_CEILING_MS` / `SPEC_BUDGET_MS`）；⛔ 不动三个用例的 `expect`；⛔ 不加 Playwright `retries`、不 skip、不 stub；⛔ 不搬走 AC-177 的真实点击 + 宿主读回、AC-179 的几何读数。守卫只允许**重放导航**，探不到时必须红得可读，绝不静默放行。

## AC

- [x] AC1 静态算式可检：改后的常数下，以「首跳用满 `NAVIGATION_PROBE_MS` + 首落点探针用满 `STARTUP_PROBE_MS`」为最坏情形，`首跳界 + 首落点探针 + 重放一跳 + 重放落点探针 ≤ 改后的 STARTUP_PROBE_DEADLINE_MS` 成立，且没有任何一次 `present()` 调用拿到超过它一档的预算。验证：`grep -n "STARTUP_PROBE_DEADLINE_MS\|NAVIGATION_PROBE_MS\|STARTUP_PROBE_MS\|STARTUP_RELOAD_PROBE_MS" e2e/resident-ui-layout.spec.ts` 的逐字输出 + 文件里逐字算式入档。
- [x] AC2 慢首跳真的自愈（承重）：在 AC-178 用例的首次启动导航前注入一个**确定性的**慢首跳（只在第一次文档或入口模块请求上把响应拖过 `NAVIGATION_PROBE_MS`，其后正常服务，或等价的确定性落点不中注入），判据命令逐字不改仍 `EXIT=0`，且逐字日志里能读出 **≥2 次导航尝试**（首跳 + 至少一次 `page.reload()`）后落点成功。登记注入 diff、逐字日志、`echo $?`、wall；随后还原并证明零残留（`git status --porcelain` 回到注入前）。
- [x] AC3 take-fake 必须红（承重）：只把守卫还原成改前预算算术（`STARTUP_PROBE_DEADLINE_MS=14_000`、`NAVIGATION_PROBE_MS=8_000`、`STARTUP_PROBE_MS=8_000`）时，**同一**注入下守卫以非零退出、日志只有 **1 跳**（无重放）、红落在守卫自己的署名错误（`navigateBounded` 的 `never rendered …` 一族）。登记变异 diff、逐字失败行、`echo $?`；还原后判据回到 `EXIT=0`。
- [x] AC4 判定面一字未改：`git diff develop -- e2e/resident-ui-layout.spec.ts | grep -c "^-.*expect("` 为 **0**；`git diff develop -- playwright.config.ts` 为空；判据命令逐字不变；三个用例的产品读数（switch count、几何、关闭可点）原样。验证：上述各命令的逐字输出。
- [x] AC5 bounded-failure 仍受限（AC-177 守卫契约）：把一次启动落点临时指向不可能出现的 sentinel（如 `[data-sentinel-never-mounts]`）时，判据在整跑墙钟仍处本族天花板内（单 spec < `55_000`ms / gate `60_000`ms）以非零退出，且错误里带页面文本与失败请求列表。登记 wall 与 `echo $?`；同时说明改后的 deadline 是否仍让 bounded failure 在 30s 内，若超出须调常数同时满足 AC1。
- [x] AC6 负载下连续绿：判据命令连续 **≥5 次**全部 `exit 0`、每次 wall < `55_000`ms；其中至少一次与 ≥4 份兄弟 e2e spec 并发。如实登记宿主 load；并发那次若兄弟 spec 自己红，须点名归因、不计入本条。验证：逐次 `echo $?` + wall。
- [x] AC7 静态门与判据加载：`npm run typecheck` 退出 0；`npx playwright test e2e/resident-ui-layout.spec.ts --list` 退出 0 并列出三个用例；`npx oxlint e2e/resident-ui-layout.spec.ts` 的新增诊断数为 0（与 develop 版本对照）。验证：命令与退出码。

## DoD

判据物 `npx playwright test e2e/resident-ui-layout.spec.ts -g "composer has no resident switch"`（逐字不改）在改后的树上**真的跑过**：≥5 连绿（含一次与 ≥4 份兄弟 e2e spec 并发，则不计兄弟 spec 自己的红）逐次 `exit`/wall 入档；慢首跳注入下日志逐字出现 ≥2 次导航尝试（首跳 + `page.reload()`）后落点成功；把预算还原成改前算术的同一注入只有 1 跳并以守卫自己的署名错误红；AC-177/179 的读数与三个用例的 `expect` 一字未改由 AC4 机械证明。driver 的下一轮 goal-gate 重跑该判据翻绿并把 pass 写进 `.quay/gate-events.jsonl`（AC-178 的台账尾部不再是 CURRENTLY FALSE）。⛔ 不得用改断言 / skip / `retries` / 改判据命令换绿。完成记录里必须写明：本仓修掉的是**响应方式**（重放预算算术），触发源（Vite mid-run full-reload / 宿主 `net::ERR_NETWORK_CHANGED` / auth cold boot）不在本仓可控范围内 —— 因此这条判据的稳定性依赖守卫，而不是依赖触发源消失。

## Touches

- e2e/resident-ui-layout.spec.ts
- tasks/gap-ac178-startup-guard-cannot-afford-a-replay.md

## Completion record (2026-12-15, worker session)

实现提交 `4eba6beee` on `task/gap-ac178-startup-guard-cannot-afford-a-replay`（`git merge --no-edit develop` → `Already up to date`）。改动只在 `e2e/resident-ui-layout.spec.ts`：常数 `8_000/8_000/3_000/14_000` → `5_000/5_000/3_000/20_000`，`navigateBounded` 逐跳署名日志（hop N / page.goto|page.reload / 预算 / 落地耗时）。判据命令逐字未改。

本仓修掉的是**响应方式**（重放预算算术）；触发源（Vite mid-run full-reload / 宿主 `net::ERR_NETWORK_CHANGED` / auth cold boot）不在本仓可控范围内 —— 因此这条判据的稳定性依赖守卫，而不是依赖触发源消失。

### AC1 — static arithmetic

`grep -n "STARTUP_PROBE_DEADLINE_MS\|NAVIGATION_PROBE_MS\|STARTUP_PROBE_MS\|STARTUP_RELOAD_PROBE_MS" e2e/resident-ui-layout.spec.ts`（逐字）:

```
430:const STARTUP_PROBE_MS = 5_000;
432:const STARTUP_RELOAD_PROBE_MS = 3_000;
444:const NAVIGATION_PROBE_MS = 5_000;
458: *   first hop        NAVIGATION_PROBE_MS      = 5_000
459: * + first landing    STARTUP_PROBE_MS         = 5_000
460: * + replay hop       NAVIGATION_PROBE_MS      = 5_000
461: * + replay landing   STARTUP_RELOAD_PROBE_MS  = 3_000
463: *   worst case                                = 18_000  ≤  STARTUP_PROBE_DEADLINE_MS = 20_000
476:const STARTUP_PROBE_DEADLINE_MS = 20_000;
553:  const deadline = startedAt + STARTUP_PROBE_DEADLINE_MS;
563:    const hopTimeout = Math.min(NAVIGATION_PROBE_MS, budgetMs());
582:    const landingBudget = Math.min(isFirstHop ? STARTUP_PROBE_MS : STARTUP_RELOAD_PROBE_MS, budgetMs());
```

Worst case 5_000 + 5_000 + 5_000 + 3_000 = 18_000 ≤ 20_000. Every `present()` call is handed `Math.min(<its tier>, budgetMs())`, so no call receives more than its own tier (first landing 5_000, every replay landing 3_000) and none can overrun the deadline.

### AC2 — slow first hop self-heals (load-bearing)

Temporary injection diff (installed inside `openPage` after the page exists, restored before commit):

```diff
+  // TEMPORARY AC2/AC3 INJECTION — restored before commit (evidence only).
+  let injectedSlowFirstHop = false;
+  await page.route('**/src/main.tsx*', async (route) => {
+    if (!injectedSlowFirstHop) {
+      injectedSlowFirstHop = true;
+      console.log('[e2e] injection: holding the first app-entry request past the navigation budget');
+      await new Promise((resolve) => setTimeout(resolve, NAVIGATION_PROBE_MS + 6_000));
+    }
+    await route.continue().catch(() => undefined);
+  });
```

The first document commits (so a replay has a url) but its app entry is held past the navigation budget, so the first hop cannot mount; every later request, including the replay's own entry, is served normally. Criterion command verbatim, exit and wall: `EXIT=0 WALL=21862ms`. Verbatim log:

```
[e2e] client startup: hop 1 (page.goto /session/424e3f5c-3516-4072-a6fc-d302c4826608) begins with 5000ms of navigation budget
[e2e] injection: holding the first app-entry request past the navigation budget
[e2e] client startup: hop 1 (page.goto) did not finish navigating in 5000ms: page.goto: Timeout 5000ms exceeded.
[e2e] client startup: hop 2 (page.reload /session/424e3f5c-3516-4072-a6fc-d302c4826608) begins with 5000ms of navigation budget
[e2e] client startup: hop 2 (page.reload) navigated in 1508ms
[e2e] client startup: the transcript pane for the resident arm (424e3f5c-3516-4072-a6fc-d302c4826608) landed after 12125ms (attempt 2, page.reload)
 1 passed (20.9s)
```

≥2 navigation attempts observed (hop 1 + hop 2), landing succeeded on attempt 2. Restore: `git checkout -- e2e/resident-ui-layout.spec.ts`; `git status --porcelain` output empty (zero residue), and subsequent runs green.

### AC3 — take-fake red (load-bearing)

Same injection plus only the pre-fix arithmetic restored (`STARTUP_PROBE_MS=8_000`, `NAVIGATION_PROBE_MS=8_000`, `STARTUP_PROBE_DEADLINE_MS=14_000`). `EXIT=1 WALL=21385ms`; verbatim log/failure:

```
[e2e] client startup: hop 1 (page.goto /session/d8482e20-6577-45e4-a24c-918325de44d6) begins with 8000ms of navigation budget
[e2e] injection: holding the first app-entry request past the navigation budget
[e2e] client startup: hop 1 (page.goto) did not finish navigating in 8000ms: page.goto: Timeout 8000ms exceeded.
    Error: the transcript pane for the resident arm (d8482e20-6577-45e4-a24c-918325de44d6) never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.goto: Timeout 8000ms exceeded.
 1 failed
```

Exactly 1 hop (no hop 2), red on `navigateBounded`'s own `never rendered …` error. Restore: `git checkout -- e2e/resident-ui-layout.spec.ts`; porcelain empty; the criterion is green again on the restored tree (the AC6 run 1 below, `EXIT=0`, after the same restore).

### AC4 — judged surface unchanged

```
$ git diff develop -- e2e/resident-ui-layout.spec.ts | grep -c "^-.*expect("
0
$ git diff develop -- playwright.config.ts | wc -c
0
```

Criterion command unchanged. Product readings from the post-restore green run (run 1):

```
resident.composer.switch.count=0
resident.page.switch.count=0
per-run.composer.switch.count=0
per-run.page.switch.count=0
empty.page.switch.count=1
```

### AC5 — bounded failure still bounded

Temporary sentinel mutation (one startup landing only): `appears(page.locator(PANE), budgetMs)` → `appears(page.locator('[data-sentinel-never-mounts]'), budgetMs)` on the resident arm. `EXIT=1 WALL=28527ms` (< `55_000` single-spec, < `60_000` gate); verbatim failure tail:

```
[e2e] client startup: hop 1 (page.goto /session/245428ed-6dbd-4d7e-8ebe-7a9cb7abc7e0) begins with 5000ms of navigation budget
[e2e] client startup: hop 1 (page.goto) navigated in 2111ms
[e2e] client startup: hop 2 (page.reload ...) begins with 5000ms of navigation budget
[e2e] client startup: hop 2 (page.reload) navigated in 1082ms
[e2e] client startup: hop 3 (page.reload ...) begins with 5000ms of navigation budget
[e2e] client startup: hop 3 (page.reload) navigated in 975ms
[e2e] client startup: hop 4 (page.reload ...) begins with 4717ms of navigation budget
[e2e] client startup: hop 4 (page.reload) navigated in 994ms
[e2e] client startup: hop 5 (page.reload ...) begins with 689ms of navigation budget
[e2e] client startup: hop 5 (page.reload) did not finish navigating in 689ms: page.reload: Timeout 689ms exceeded.
    Error: the transcript pane for the resident arm (245428ed-...) never rendered, so this run's client never came up to a document that stays (the navigation itself failed: page.reload: Timeout 689ms exceeded.
    ): the page shows "Cloudpit\n\nLoading authentication state…"; console errors: Failed to load resource: the server responded with a status of 403 () | ... ; failed requests: <none>
 1 failed
```

The signed error carries both the page text and the failed-request list field (empty on this run — the page loaded fine, so no requestfailed event; the console-error list carried the 403s). The 20s deadline does still keep bounded failure inside 30s on this host: 28_527ms total wall, so no constant adjustment was needed. Restore: `git checkout -- e2e/resident-ui-layout.spec.ts`; porcelain empty.

### AC6 — five consecutive green runs, one concurrent

| run | mode | exit | wall | criterion elapsed |
|---|---|---|---|---|
| 1 | sequential | 0 | 12_161ms | 11_373ms |
| 2 | sequential | 0 | 12_653ms | 11_849ms |
| 3 | sequential | 0 | 12_409ms | 11_640ms |
| 4 | sequential | 0 | 12_966ms | 12_229ms |
| 5 | concurrent with 4 sibling e2e specs | 0 | 13_640ms | 12_835ms |

Concurrent siblings (separate `npx playwright test` processes): `session-filter` 0/24_175ms, `model-library` 0/20_669ms, `access-tokens-settings` 0/24_175ms, `mcp-settings` 0/20_120ms — all green, so none needs attribution/exclusion. Host load (128 cores): 1-min load 18.18 before, 22.67 after the concurrent run (15-min 26.37→26.52). Every wall < 55_000ms.

### AC7 — static gates

- `npm run typecheck` → `TYPECHECK_EXIT=0` (`tsc --noEmit` for root, server, scripts).
- `npx playwright test e2e/resident-ui-layout.spec.ts --list` → `LIST_EXIT=0`, lists the three named cases plus the pre-existing pill case (4 tests total; develop's file lists the same 4 — 3 top-level `test(` blocks and the nested AC-177 describe case; the extra pill case predates this task and is untouched here).
- `npx oxlint e2e/resident-ui-layout.spec.ts` → exit 0 with no diagnostics on both the changed file and the develop version (A/B in place), so the new-diagnostic count is 0.

### ADR-007

该轴仍暗,理由:本次只改 e2e/resident-ui-layout.spec.ts 的启动守卫常数与逐跳日志，不进入 src/server 导入图，L_G/L_D 无可测增量。

### DoD state

Criterion really ran on the changed tree: five consecutive greens (one concurrent with four sibling specs) with per-run exit/wall recorded above; under the slow-first-hop injection the log shows two navigation attempts (hop 1 + `page.reload`) before the landing; restoring the pre-fix arithmetic under the same injection leaves one hop and the guard's own `never rendered …` red; AC-177/179 readings and the three cases' `expect` lines are untouched (AC4: zero removed `expect(` lines, empty `playwright.config.ts` diff). The driver's next goal-gate re-run of the criterion (which writes the pass into `.quay/gate-events.jsonl`) is the fan-in's step, not this worker's.
