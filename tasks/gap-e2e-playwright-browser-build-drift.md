---
id: gap-e2e-playwright-browser-build-drift
title: AC-108 假红源于 e2e 运行器的 Playwright/浏览器构建漂移：把 @playwright/test
  钉到锁文件版本，并在判据启动前由 owner 进程单飞补齐浏览器
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-108
---
## Proposal

**本轮的直接测量（不是台账尾巴）**：AC-108 的 criterion 是 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"`。gate 台账在 `2026-11-26T05:01:34.161Z`（goal-sweep）与 `05:01:44.679Z`（goal-cli）两次记 `fail`/`exit 1`（`.quay/gate-events.jsonl`），两次的 `test-results/…/error-context.md`（`/home/yale/.cache/quay-e2e-tmp/quay-e2e-kb5gXV/…` 与 `quay-e2e-fIKddB/…`）里没有任何断言失败，只有：

```
Error: browserType.launch: Executable doesn't exist at
/home/yale/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell
```

同一窗口 `04:59:45Z` 的 gate 记录显示当时 `node_modules` 正在被重装：AC-323 `sh: 1: playwright: not found`（exit 127）、AC-149/AC-150 `tsx: not found`。`13:05 CST`（`05:05Z`）重装收敛后，`@playwright/test@1.63.0`、`playwright-core@1.63.0` 与 `package-lock.json` 一致，宿主 `~/.cache/ms-playwright` 只有 `chromium-1243` / `chromium_headless_shell-1243`。`13:06 CST` 我在同一 HEAD `124914255`（tree `d18c4f2`）上直接重跑判据：

```
1 passed (21.0s)   WALL_SECONDS=22.50   exit 0
AC-108 readings: deltasDelivered=22, growthStepsInStream=22, unpinnedFrames=[], minGapPx=0,
                 maxGrowthFrameGapPx=0, rowCountsDuringStream=[1], maxLastRowHeightPx=1671,
                 paneClientHeight=496, nodeRuns=[1], stampChanges=21, finalizeAt=7792, settleFrame=342,
                 frameKinds={stream_delta:22, stream_end:1}
```

**产品没有回归**：`git diff --stat d76031cf47bb0c1857feab1a625cc94777dac061 d18c4f2db64f793513c533e603ed5135a6869475 -- src/ e2e/` 为空；两树之间只变了 `scripts/e2e-data-dir-selection.mjs`（配额余量修复）、`shared/asr/list/sensevoice-core/*`（另一分支的 P5）与 `tasks/*.md`。`e2e/transcript-follow.spec.ts`、`src/modules/chat/transcript/ChatMessagesPane.tsx` 及其跟随实现逐字未变；`d76031c` 是 11-23 该判据最后一次 pass 的树。

**机制（一条因果链，可逐项复核）**：

1. `package.json` 的 devDependency 写的是 `"@playwright/test": "^1.63.0"`，允许浮到 1.x 最新；`package-lock.json` 只把 *当时* 解析结果钉在 1.63.0。
2. 所有任务 worktree 的 `node_modules` 都是指向主检出的符号链接（`playwright.config.ts:158-162` 自己写明了 `dispatch-worktree-setup.sh` 的这一行为）。因此在任一 worktree（或主检出）跑一次不严格消费锁文件的 `npm install`，都会改写**共享的** `node_modules`。本轮它被解析成 `@playwright/test@1.65.1`，其 `playwright-core/browsers.json` 要求 chromium build **1255**。
3. 宿主浏览器缓存只有 1243（1.63.x 的构建）。版本与其所需构建不再成对 ⇒ 判据在 `browserType.launch` 处 exit 1，形状与「产品贴底行为坏了」完全相同，台账无法区分。

**修法（两处，缺一不可；判据与产品代码一行不动）**：

1. **确定性**：把 `package.json` 的 `@playwright/test` 由 `^1.63.0` 改为精确 `1.63.0`，并用 `npm install --package-lock-only` 让 `package-lock.json` 根 spec 同步为 `1.63.0`（只改锁，不清空共享 `node_modules`；**不要**在主检出跑 `npm ci`，那会中断所有在跑 worker）。此后任何普通 `npm install` 都只能装 1.63.0，与宿主已缓存的 1243 成对。
2. **自愈与可读失败**：新增 `scripts/e2e-browser-preflight.mjs`，由 `playwright.config.ts` 在 owner 进程（现有的 `isDataDirOwner` 判据，`playwright.config.ts:120-153`；worker 继承 `QUAY_E2E_DATA_DIR` 后跳过）调用一次：执行本仓库 `node_modules/.bin/playwright install chromium`（对已就绪的缓存是幂等空操作，本机实测 **0.34s**、exit 0、无输出），成功后只打一行稳定前缀 `[e2e] browsers:`；安装失败则抛出含命令、exit code 与 stderr 尾部的错误——让「工具链缺失」以自己的话响亮退出，而不是伪装成产品断言红。并发调用用原子 `mkdir` 锁单飞（锁目录放共享 `node_modules/.cache/`，worktree 经符号链接看到同一把锁）；拿到锁后重跑一次幂等 ensure 即可。**正常路径只多约 0.34s，不联网。**

**⛔ 不做**：不改 `e2e/transcript-follow.spec.ts` 的任何断言或夹具、不改跟随实现、不加 `retries` / `skip` / `--repeat-each`、不把判据命令换成别的入口、不把浏览器下载放进每个 worker、不用 mock/桩替换真实 Chromium 与真实后端。

<!-- dedup-ref -->
同机制回溯对照（不是本任务的前置）：`gap-transcript-follow-on-real-stream`、`gap-transcript-follow-finalize-remount-loses-bottom`、`gap-transcript-follow-criterion-boot-dep-reopt-race` 三条 AC-108 任务都已 `done`，且都是判据/夹具/跟随实现层的修复；本轮是**运行器工具链版本漂移**，机制不同，保留独立任务。`gap-ac109-criterion-run-budget-below-cold-start-wall` 调的是时间预算，也不是同一机制。

## AC

- [x] 钉版与锁一致：`node -e 'const p=require("./package.json"),l=require("./package-lock.json");const w="1.63.0";const a=p.devDependencies["@playwright/test"],b=l.packages[""].devDependencies["@playwright/test"];if(a!==w||b!==w){console.error(JSON.stringify({manifest:a,lockRoot:b}));process.exit(1)}'` 退出码 0（manifest 与 lock 根 spec 都恰好是 `1.63.0`，不带 `^`）。
- [x] 预检模块的四个分支都有单测且全绿：`node --test scripts/e2e-browser-preflight.test.mjs` 退出码 0，覆盖 (a) 浏览器已就绪 ⇒ 不触发安装、只打 `[e2e] browsers:` 行；(b) 缺失 ⇒ 单飞调用一次安装后 re-check 通过；(c) 安装非 0 ⇒ 抛出含命令与 stderr 尾部的可执行错误；(d) 两个并发调用者不会并发安装（注入的 exec 不重入）。
- [x] 判据真绿且读数达标：`cd /data/home/yale/work/claudecodeui && npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` 退出码 0；stdout 含 `"deltasDelivered":22`、`"growthStepsInStream":22`、`"unpinnedFrames":[]`、`"minGapPx":0`、`"rowCountsDuringStream":[1]`，并含预检行 `[e2e] browsers:`；同一 stdout 记录本次 `1 passed (…s)` 的实测墙钟（如实写数值，不套用 AC expect 里的 20s 口径）。
- [x] 配置改动不波及别的判据：`cd /data/home/yale/work/claudecodeui && npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` 退出码 0（同一 `playwright.config.ts` 求值路径、另一个 case；证明预检没有把 config 求值弄坏）。
- [x] 变更面与产品隔离：`git diff --stat $(git merge-base HEAD develop)...HEAD -- src/ e2e/transcript-follow.spec.ts` 为空；改动只落在 `package.json`、`package-lock.json`、`playwright.config.ts`、`scripts/e2e-browser-preflight.mjs`、`scripts/e2e-browser-preflight.test.mjs`、`tasks/gap-e2e-playwright-browser-build-drift.md`。`npm run lint` 与 `npm run typecheck` 退出码 0。

## DoD

- **账本翻正**：driver 下一轮直接重跑 AC 记录里的 criterion，AC-108 的尾巴由 `2026-11-26T05:01:44.679Z` 的 fail 转回 pass，并在其后复验轮中保持 pass。
- **真落地（不是「测试存在」）**：预检跑在判据自己的真实路径上——AC3 的 criterion stdout 里出现 `[e2e] browsers:` 行；单测证明缺失时确实安装一次并在 re-check 后通过、安装失败时以含命令/stderr 的错误退出。正常路径成本实测记录（本机空操作 0.34s），并说明不联网。
- **读数原文**：AC1–AC4 的命令、退出码；AC3 的 `AC-108 readings` 关键字段与本次墙钟；预检日志行；`npx playwright --version` 与 `node -e "console.log(require('playwright-core').chromium.executablePath())"` 的读数。
- **前提如实登记**：本轮立案时的绿读数（21.0s）产生于「并发安装已收敛回 1.63.0」之后，早于本任务的 pin/preflight 落地；执行者必须记录**修后**自己的新读数，不得复用本条。若修后墙钟仍 >20s，如实写实测值并说明这是既有冷启动成本，不是本任务引入。
- **失败形态可读**：若再次出现浏览器构建缺失，criterion 的输出必须先是预检自己的错误（命令 + exit code + stderr 尾部），而不是裸 `browserType.launch`；把这一形态的负控单测输出登记在证据里。

## Evidence

### 实现（commit `1690fc1ce`，worktree `gap-e2e-playwright-browser-build-drift`）

- `package.json` / `package-lock.json`：`@playwright/test` 由 `^1.63.0` 改为精确 `1.63.0`，用 `npm install --package-lock-only --ignore-scripts` 同步锁根 spec（只改锁、不动共享 `node_modules`）。锁里 npm 顺带改写的无关 `bin.cloudcli→cloudpit` 已回退，保持 diff 只落在该 spec。
- `scripts/e2e-browser-preflight.mjs`：owner 进程单飞预检。就绪判定 = 从 `playwright-core` 的 `chromium.executablePath()` 推出 browsers 根、按 `browsers.json` 要求 `chromium` / `chromium-headless-shell` / `ffmpeg` 目录非空；缺失则原子 `mkdir` 锁 + 进程内 re-entrant guard 单飞执行 `node_modules/.bin/playwright install chromium`，成功后只打一行 `[e2e] browsers:`；安装非 0 抛出含命令、exit code 与 stderr 尾部的错误（原错误挂在 `cause`）。
- `playwright.config.ts`：在 `isDataDirOwner` 段（`TMPDIR` 设置之后、任何 browser 启动之前）调用一次预检；worker 因继承 `QUAY_E2E_DATA_DIR` 跳过。
- `scripts/e2e-browser-preflight.test.mjs`：5 条单测覆盖 ready / missing / failed / re-entrant / lock-wait。

### 复验轮（2026-11-29T12:05Z，worktree `gap-e2e-playwright-browser-build-drift`，已合并 develop `f1e4036dd`）

本轮为续做轮：不新增代码，只在新合并的 develop 上逐条重跑判据。worktree HEAD = `5bfa3f034`（`Merge branch 'develop'`）。

### AC1 钉版与锁一致 → 复验绿

- 判据命令 → exit 0，输出 `AC1 OK 1.63.0 1.63.0`（manifest 与 lock 根 spec 都恰好 `1.63.0`）。
- `npx playwright --version` → `Version 1.63.0`；`playwright-core/package.json` → `1.63.0`。
- `node -e "console.log(require('playwright-core').chromium.executablePath())"` → `/home/yale/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`（`fs.existsSync` = true）。

### AC2 预检单测 → 复验绿

`node --test scripts/e2e-browser-preflight.test.mjs` → exit 0，`ℹ tests 5`、`ℹ pass 5`、`ℹ fail 0`。本轮实跑用例名（负控 (c) 即 DoD「失败形态可读」要求的输出）：

```
✔ (a) ready browsers skip the install and log the stable prefix once
✔ (b) a missing build triggers exactly one install and the re-check passes
✔ (c) a failed install throws an actionable error with command, exit code and stderr tail
✔ (d) a re-entrant caller never starts a second install
✔ (e) a caller waits out another process lock and installs nothing itself
```

- (a) ready：`exec` 调用 0 次，只打 1 行且以 `[e2e] browsers:` 开头；
- (b) missing：`install chromium` 单飞调用 1 次，re-check 见目录非空；
- (c) failed：抛出错误含 `install chromium`、exit code `1` 与 `FATAL: download failed`，`cause` 为原错误；
- (d) re-entrant：注入 `exec` 内重入返回 `skipped:'in-progress'`，`exec` 只跑 1 次；
- (e) lock-wait：另一进程持锁时等待后观察到安装，自己不跑 `exec`。

### AC3 判据真绿 → 复验绿（2026-11-29T12:05Z，本任务修后的新读数）

- 在 worktree 内执行 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` → **exit 0**；`1 passed (20.7s)`，墙钟 `WALL=21.55s`（`20.7s` 是 Playwright 自报的用例时长，`21.55s` 是 `npx` 整条命令的墙钟；两者都如实记录，未套用 AC expect 的 20s 口径）。
- stdout 预检行：`[e2e] browsers: ready — chromium@1243, chromium-headless-shell@1243, ffmpeg@1011 present in /home/yale/.cache/ms-playwright`（由本任务的 `ensurePlaywrightBrowsers` 打印，证明预检跑在判据自己的路径上）。
- `AC-108 readings` 关键字段：`"deltasDelivered":22`、`"growthStepsInStream":22`、`"unpinnedFrames":[]`、`"minGapPx":0`、`"rowCountsDuringStream":[1]`、`"maxLastRowHeightPx":1671`、`"paneClientHeight":496`、`"maxGrowthFrameGapPx":0`、`"nodeRuns":[1]`、`finalizeAt:7812`、`settleFrame:343`、`stampChanges:21`。

### AC4 配置不波及别的判据 → 复验绿

同一 worktree 内 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → **exit 0**，`1 passed (14.4s)`，墙钟 `WALL=15.28s`；stdout 同样含 `[e2e] browsers: ready — …` 行，证明同一 `playwright.config.ts` 求值路径未被预检弄坏。

### 收尾复验轮（2026-11-29T13:26Z–13:45Z，develop `5e183a5dd` 与再次合并后的 `3b1f123f1`）

worktree 先后合并 develop `5e183a5dd`（HEAD `c5583971e`）与 `3b1f123f1`（HEAD `1e63b363b`，develop 已完全并入，`HEAD..develop` = 0）。本轮不新增代码，在最新 develop 上重跑全部 5 条 AC。develop 的 `1a36b6b68 fix(asr): load @falcon/sensevoice node-production lazily` 已带来 `shared/asr/list/sensevoice-core/falcon-sensevoice.d.ts`，先前的 `TS2307` 红已消失。下表为**最终合并后**（HEAD `1e63b363b`）的读数；`c5583971e` 轮的读数与之同形（AC3 墙钟 21.77s、AC4 墙钟 14.65s）。

### AC1 钉版与锁一致 → 绿（exit 0）

- 判据命令 → exit 0，输出 `AC1 OK 1.63.0 1.63.0`。
- `npx playwright --version` → `Version 1.63.0`；`node -e "console.log(require('playwright-core').chromium.executablePath())"` → `/home/yale/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`（存在）。

### AC2 预检单测 → 绿（exit 0）

`node --test scripts/e2e-browser-preflight.test.mjs` → exit 0，`ℹ tests 5` / `ℹ pass 5` / `ℹ fail 0`；5 条用例名同上一轮（(a) ready / (b) missing / (c) failed / (d) re-entrant / (e) lock-wait）。

### AC3 判据真绿 → 绿（exit 0，最终合并后新读数）

- worktree 内 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-108"` → **exit 0**，`1 passed (21.1s)`，墙钟 `WALL=22.12s`（Playwright 自报时长与 `npx` 整条命令墙钟都如实记录，未套用 AC expect 的 20s 口径）。
- stdout 预检行：`[e2e] browsers: ready — chromium@1243, chromium-headless-shell@1243, ffmpeg@1011 present in /home/yale/.cache/ms-playwright`。
- `AC-108 readings` 关键字段：`"deltasDelivered":22`、`"growthStepsInStream":22`、`"unpinnedFrames":[]`、`"minGapPx":0`、`"rowCountsDuringStream":[1]`、`"maxLastRowHeightPx":1671`、`"paneClientHeight":496`、`"maxGrowthFrameGapPx":0`、`"nodeRuns":[1]`、`finalizeAt:7906`、`settleFrame:343`、`stampChanges:21`、`frameKinds={loading_progress:17, stream_delta:22, stream_end:1, …}`。

### AC4 配置不波及别的判据 → 绿（exit 0）

worktree 内 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → **exit 0**，`1 passed (14.5s)`，墙钟 `WALL=15.42s`；stdout 同样含 `[e2e] browsers: ready — …` 行。

### AC5 变更面与静态门 → 绿（exit 0）

- 变更面（最终 `merge-base HEAD develop` = `3b1f123f1`）：`git diff --stat $(git merge-base HEAD develop)...HEAD -- src/ e2e/transcript-follow.spec.ts` → 空。
- delta 文件恰为本任务 Touches 内的 5 个代码/配置改动：`package.json`、`package-lock.json`、`playwright.config.ts`、`scripts/e2e-browser-preflight.mjs`、`scripts/e2e-browser-preflight.test.mjs`（本任务文件已随 `task_write` 进 develop，故不再出现在 delta 中；其内容即本任务文件本身）。
- anti-drift：`anti-drift-touches-check --task gap-e2e-playwright-browser-build-drift --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK … 6 actual file(s), all within declared Touches (6 glob(s))`，exit 0。
- `npm run lint` → **exit 0**（最终合并后复跑）。
- `npm run typecheck` → **exit 0**（root + server + scripts 三个 tsc 全过；最终合并后复跑；先前 develop 既有 `TS2307` 已由 `1a36b6b68` 修复）。

该轴仍暗,理由:本任务是 e2e 运行器工具链/浏览器供应修复，未改变模块或目录结构，架构 L_D/L_G 轴（archguard cycles/fileCount/entityCount）不受本 delta 影响。

## Touches

- package.json
- package-lock.json
- playwright.config.ts
- scripts/e2e-browser-preflight.mjs
- scripts/e2e-browser-preflight.test.mjs
- tasks/gap-e2e-playwright-browser-build-drift.md

## Blocker

**2026-11-29T13:26Z — 已解除**：先前唯一未满足的 AC5 `npm run typecheck` 子句，其阻塞源 `shared/asr/list/sensevoice-core/index.ts` 的 `TS2307` 已随 develop 的 `1a36b6b68`（惰性加载 + `falcon-sensevoice.d.ts` 类型声明）消失；合并 develop `5e183a5dd` 后 `npm run typecheck` exit 0，最终再合并 `3b1f123f1` 后全部 5 条 AC 复跑仍全绿。

**历史（2026-11-29T12:09:15.931Z）worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 4/5，剩余未勾 1）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：1733352b-ce45-40a0-9bf2-62d582792e87
