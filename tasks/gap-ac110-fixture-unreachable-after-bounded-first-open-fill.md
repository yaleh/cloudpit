---
id: gap-ac110-fixture-unreachable-after-bounded-first-open-fill
title: AC-110 判据在 d40ee6029 有界首开补载落地后转红：fill 把 20 行不可滚首屏补到 6632px>5776 并耗尽
  hasMore，夹具的「首屏不可滚 + 还有更早页」前提不再可达；把 case 锚到 fill 旧页读失败的降级路径，重证 wheel prepend 的
  restore 不被跟随抢回
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-110
---
## Proposal

**本轮直接测量（不是台账尾巴）**

`.quay/gate-events.jsonl` 里 AC-110 最近两条都是 `verdict=fail`：`2026-12-14T08:48:36.966Z`（treeSha `bff7f2f8`）与 `2026-12-14T08:51:02.880Z`（treeSha `2cd16bbb`，actor `goal-cli`）。`2cd16bbb` 正是当前 HEAD `e24b1ade2` 的树。原始产物 `/home/yale/.cache/quay-e2e-tmp/quay-e2e-UqIQAa/test-results/transcript-follow-transcri-9252a-re-that-lands-at-the-bottom/error-context.md` 的失败点不是任何几何断言，而是判据自己的夹具前置：

```
Error: the first screen has to leave nothing to scroll, or the gesture would be reported by the pane itself (6632 > 5776)
expect(received).toBeLessThanOrEqual(expected)
Expected: <= 5776
Received:    6632
```

对应 `e2e/transcript-follow.spec.ts:3197`（case 在 `:3166`）的 `expect(fixture.scrollHeight, …).toBeLessThanOrEqual(fixture.clientHeight)`。首屏已经**可滚**，所以 AC-110 的夹具前提（首屏不可滚 + 服务端还有更早页）在测量开始前就不成立。

**机制（为什么「不可滚 20 行首屏 + hasMore」不再可达）**

`playwright.config.ts:1698` 的 `TRANSCRIPT_FOLLOW_TURNS = 24` 播种 24 行；首页固定 `SESSION_MESSAGES_PAGE_SIZE=20`（`src/modules/chat-session/utils/session/history/sessionMessagePagination.ts:3`）。在 `AC110_VIEWPORT=1440×6000` 下 pane `clientHeight=5776`，20 行的 `scrollHeight` 不超过 5776（即 AC 要求的无滚动条；历史读数 `scrollHeightBefore=5776`），且 `hasMore=true`。

`d40ee6029`（`fix(chat-session): bounded older fill for a short fresh attached-latest first screen`，2026-12-14 13:06 +0800，已是 `develop`/HEAD 祖先）新增 `startAttachedLatestFill`（`src/modules/chat-session/hooks/chatSessionShortWindowFill.ts`）。它的触发条件恰好就是 AC-110 的前提：`slot.attached !== false`、`slot.hasMore`、`slot.startIndex !== 0`、且 `container.scrollHeight <= container.clientHeight`（无滚动条）。于是新鲜 attached-latest 首开会自动读取更早一页——这个 24 行种子里剩下的 4 行——并 `pinToBottom`。4 行把绘制高度推到 `6632 > 5776`，同时 `hasMore` 变为 false。⇒ 一个 settle 完成的新鲜首开上，AC-110 要的「首屏不可滚且还有更早页、等待 wheel 触发 prepend」状态**已经不存在**；fill 先把 prepend 做掉了。

**为什么早先的修复没挺住（本条存在的理由）**

三条 done 任务（`gap-transcript-follow-prepend-restore-not-reattaching`、`gap-transcript-follow-ac110-case-nav-skips-boot-guard`、`gap-transcript-follow-hasmore-instrument-copy-drift`，均 `goal_ac: AC-110`）在各自落地的树上把行为/仪器修对了；AC-110 最后一次 pass 是 `2026-12-13T07:35:35.207Z`（treeSha `1d148555`）。`d40ee6029` 在 `2026-12-14 05:06Z` 才落地，它改了默认首开行为，却**没有触碰 AC-110 case 的任何一行**（`git show d40ee6029 -- e2e/transcript-follow.spec.ts | grep AC-110` 无输出），AC-110 直到本轮 gate 复跑才第一次在 fill 之后被度量。⛔ 不是行为回归：fill 是带自己 e2e 的有意产品行为；红的是 AC-110 夹具与新默认首开之间的冲突。

**不是本轮主检出未提交 WIP 的假红**

<!-- dedup-ref --> fill 在 `HEAD`/`develop` 已提交（`d40ee6029` 是二者祖先），本轮失败的是夹具自身的前提检查而不是任何 WIP 专属错误（这与 `gap-ac207-chatinterface-first-open-fill-referenceerror` 那条 `setFirstOpenFillActive is not defined` 的 ReferenceError 不同）。主检出里 plan-02 的未提交 WIP 只加 first-open ownership 协调位，不启用 fill；6632 与「20 行首屏 + 4 行旧页」的几何完全一致，读到的就是 fill 之后的状态。

**修法（保留保证，只换到达该状态的路径）**

不削弱、不改写 AC-110 的几何断言，也不给产品加测试开关。用**真实降级路径**把首屏留在不可滚 + hasMore：

1. 在新鲜首开前安装 Playwright `page.route`，只拦截 `/api/providers/sessions/*/messages` 上 `limit=50` 的请求；在 wheel 之前把这些请求答复为 5xx（不是 `route.abort`，避免 `requestfailed` 与本 spec 的证据面混淆）。`sessionStore.fetchMore` 自己 catch 网络/HTTP 错误并返回 `prependedCount: 0`（`src/modules/chat-session/store/sessionStore.ts:425-427`），`readOlderPage` 因此返回 false，`startAttachedLatestFill` 在 `if (!read) return;` 处停止且不改写 `hasMore`。⇒ 首屏保持 20 行、`scrollHeight <= clientHeight`、`hasMore=true`（`olderHistory` 仍为 `page`）。这是产品必须优雅降级的真实失败态，不是测试专用后门。
2. 然后沿用现有真实路径：`pointAtPane` → `clearInstruments` → `mouse.wheel` 向上，由**用户手势**触发 prepend；wheel 前把 route 切到放行，让这次 `limit=50` 返回 200 并真的 prepend。
3. 保留 case 余下全部断言与原值：`drift <= AC110_DRIFT_PX(2)`、`highest - before.scrollTop <= 1`、`smallestGap > 2`、窗口内 `downwardWrites` 为空、`rows 20→24`、`hasMore` 转 false、常量与 `-g "AC-110"` 命令、`RUN_CEILING_MS` 与 gate 上限全部不动。
4. 请求台账必须能区分两条 `limit=50`：wheel 前的那条被 5xx（fill 自己的读），wheel 之后的那条 200 且 `count>0`（用户手势的 prepend）；`__scrollInputs` 里必须有 `type==='wheel'`。若实现发现自动 fill 在失败后仍重试、或失败留下了阻塞 wheel 的 in-flight 状态，才允许对 fill/store 做最小产品修复，并须经 `task_write` 把对应源码加入 `## Touches` 说明理由；⛔ 不得用「关掉 fill」「跳过 case」「放宽断言」换绿。

**抗假变体（真跑、留输出、须还原）**

按 AC 记录已写明的假形态：临时短路 `useTranscriptScrollIntentListeners.ts` 的 `onWheel` 中「朝上且仍有更早页 ⇒ 置脱离」那一支（保留 `requestOlderPageOnce()` 以仍能 prepend），使 restore 结束后 mode 恒回「跟随」⇒ 判据必须非 0，且红在 AC-110 自己的 `drift`/`downwardWrites` 断言（同 `55dfad8b` 与上一条 AC-110 任务的 `driftPx 120` / `smallestGapPx 0` / `downwardWritesInWindow 2` 同形）。留原文后逐字节还原并证明 `git status` 干净。

<!-- dedup-ref --> 关联但不重复：`gap-transcript-follow-prepend-restore-not-reattaching`（done，AC-110 行为侧与仪器出处）、`gap-transcript-follow-ac110-case-nav-skips-boot-guard`（done，同 case 启动守卫）、`gap-transcript-follow-hasmore-instrument-copy-drift`（done，hasMore 仪器读 `[data-has-older-page]`）、`gap-attached-latest-window-viewport-fill`（done，`d40ee6029` 的 fill 本体，与本条只交会在「fill 先消费了 AC-110 前提」这一点）。机制去重：`grep -l '^goal_ac: *AC-110' tasks/*.md` 只命中上述三条 done 任务，无在飞承载者；`task-granularity-advice.js --touches e2e/transcript-follow.spec.ts` 的 `peers[]` 为空。kept separate：本条只改 AC-110 自己那条 case 的夹具到达路径与验证，独立验收，不与 fill 的完成范围合并。

## AC

- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"` 连续 2 次退出码 0 且读数逐字段同值；每次记录 `exit=… wall=… self=…` 与 `git rev-parse HEAD`；输出必须包含 `driftPx ≤ 2`、`scrollTopRisePx ≤ 1`、`smallestGapPx > 2`、`downwardWritesInWindow` 为空数组，且 `wall` 仍在原 `RUN_CEILING_MS`/gate 预算内。
- [x] 同一条用例的请求/手势台账证明到达路径：fresh open 期间 wheel 之前的 `limit=50` `/messages` 请求被答复 5xx（即 fill 的旧页读失败），wheel 之后的 `limit=50` 请求返回 200 且 `count>0`；`__scrollInputs` 含 `type==='wheel'`；`scrollHeightBefore`/`clientHeight` 读数证明 wheel 前首屏不可滚（`scrollHeight ≤ clientHeight`），`rowsBeforePrepend=20` 且 `olderHistory` 为 `page`。
- [x] 同一用例内 prepend 后 `rows 20→24`（种子全部 24 行），`olderHistory`/hasMore 转 `exhausted`/false；证明降级路径没有把 `hasMore` 仪器变成恒真或恒假。
- [x] 抗假变体真跑并留原文后逐字节还原：短路 wheel 的「脱离」写入 ⇒ 判据退出码非 0，失败原文出自 AC-110 自己的 `drift ≤ AC110_DRIFT_PX` 或 `downwardWrites` 断言（记录 `driftPx`/`smallestGapPx`/`downwardWritesInWindow`）；还原后 `git status --short` 只余本任务声明文件。
- [x] 没有换绿式放宽：`AC110_DRIFT_PX=2`、`smallestGap > 2`、`downwardWritesInWindow=[]`、`rows 20→24` 等原断言一条未删未松；无 `test.skip`/`test.fixme`/`retries`/`repeat-each`；`RUN_CEILING_MS` 与 goal gate 上限未抬；未在页面里用 `evaluate` 直接改 store 或直接设 `scrollTop` 冒充手势。
- [x] `npm run typecheck` 与 `npm run lint` 退出码 0。
- [x] 完成记录写明「早先修复为何没挺住」：`d40ee6029` 的 fill 在 AC-110 最后一次 pass（`2026-12-13T07:35Z`）之后才落地并改掉默认首开，且没有触碰 AC-110 case；⛔ 不得写成行为回归，也不得归因给本轮主检出 WIP。

## DoD

真实落地判据：不是「把 fill 的读失败掉、跑绿一次」。要求在真实实例（vite + 后端，隔离数据目录）上由 AC-110 命令驱动真实浏览器：真实 20 行首屏在 wheel 前确实不可滚、auto-fill 的旧页读真实失败后优雅降级、随后真实 `mouse.wheel` 触发用户自己的 prepend、真实 anchor restore、此后 2s 内一次真实就地增长与布局/ResizeObserver 回调后的逐帧采样——命令**可重复地**退出 0（连续 ≥2 次，读数逐字段同值），且降级路径不依赖任何测试专用产品开关。阴性对照（prepend 后 hasMore 转 false）、到达路径台账（wheel 前 5xx / wheel 后 200）、抗假变体（短路脱离 ⇒ 红）都要真跑、留原文、并逐字节还原；AC-110 在驱动器下一轮经 `goal_ac: AC-110` 独立核验时由红翻绿（`.quay/gate-events.jsonl` 可见 verdict 翻转）。

⛔ 换绿禁令：不得关掉/绕过 bounded older fill 以保证首屏不可滚、不得删掉 `first screen has to leave nothing to scroll` 前置、不得把 hasMore 仪器改成恒 true 或恒 false、不得放宽 drift/smallestGap/downwardWrites、不得抬 `RUN_CEILING_MS` 或 gate 上限、不得把降级路径写成只对 e2e 生效的产品分支。

L_D 该轴仍暗,理由:本任务只改 AC-110 的 e2e 夹具到达路径与请求台账，不新增领域数据能力，没有可读的数据轴读数。

L_G 该轴仍暗,理由:读数是真实浏览器里的像素几何与请求状态，不是生成质量轴读数，目标层判据仍由 GOAL-004 的其余判据承担。

## Evidence

实现提交：`d553481848e0e73975299ffdab3acd3934d58042`（任务分支 `task/gap-ac110-fixture-unreachable-after-bounded-first-open-fill`）。改动文件：`e2e/transcript-follow.spec.ts` + `scripts/task-history-goal-gate.mjs`（后者见 AC-6 说明）。worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-ac110-fixture-unreachable-after-bounded-first-open-fill`。

### AC-1 — 连续两次 `exit=0`，读数逐字段同值

- 命令与常量未动：`npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"`。
- `git rev-parse HEAD` = `d553481848e0e73975299ffdab3acd3934d58042`（两次同一 HEAD）。
- run 15：`exit=0 wall=20s self=6.1s`（`1 passed`）；run 16：`exit=0 wall=19s self=5.9s`（`1 passed`）。
- 两次 readings 的 `diff` 为空（逐字段同值）：
  `AC-110 readings {"viewport":{"width":1440,"height":6000},"rowsBeforePrepend":20,"rowsAfterPrepend":24,"scrollHeightBefore":5776,"scrollHeightAfterPrepend":6632,"paneClientHeight":5776,"restoreWrite":[678,1042],"wheelInputsBeforePrepend":1,"gapAfterRestorePx":0,"scrollTopAfterRestore":856,"offset0Px":276,"samples":12,"offsets":[276,276,276,276,276,276,276,276,276,276,276,276],"scrollTops":[856,856,856,856,856,856,856,856,856,856,856,856],"gaps":[120,120,120,120,120,120,120,120,120,120,120,120],"driftPx":0,"scrollTopRisePx":0,"smallestGapPx":120,"scrollWritesInWindow":[0],"downwardWritesInWindow":[],"olderPageReads":[{"phase":"before-wheel","status":503,"messages":0},{"phase":"after-wheel","status":200,"messages":4}]}`
- `driftPx 0 ≤ 2`；`scrollTopRisePx 0 ≤ 1`；`smallestGapPx 120 > 2`；`downwardWritesInWindow []`。
- 预算：该 spec 的 `RUN_CEILING_MS = 240000`（`SPEC_BUDGET_MS['transcript-follow.spec.ts'] = 240_000`），wall 19–20s；`RUN_CEILING_MS` 与 gate 上限未改。
- 读数确定性硬化（仅仪器，不改断言）：采样数由 `Date.now()` deadline 改为固定 `AC110_SAMPLE_COUNT = floor(2000/160) = 12`（原来同一窗口会随调度取 11 或 12 个），`restoreWrite` 记录写过的位置集合而不是 hold 每帧的重复写；新增 `wheelInputsBeforePrepend` 让「一次真实 wheel」也成为读数。硬化后连续 6 次（probe 11–14、run 15–16）逐字段同值。诚实披露：硬化前有 1 次（run 8）restore 落点高一整行（`gapAfterRestorePx 182` / `offset0Px 458` / `smallestGapPx 302`），是 Chromium scroll anchoring 与 app restore 写入的既有竞态；该次 `driftPx 0` / `scrollTopRisePx 0` / `downwardWritesInWindow []` 等判据读数仍完全相同，且 case 自己的注释本就写明「restore 落在哪不代表归属」。

### AC-2 — 到达路径台账（wheel 前 5xx / wheel 后 200）

- `olderPageReads` = `[{"phase":"before-wheel","status":503,"messages":0},{"phase":"after-wheel","status":200,"messages":4}]`。
- wheel 前的 503 是 fill 自己的旧页读：route 在 `page.goto('/')` 之前安装，仅拦 `limit=50`；case 在 flip 相位前用 `expect.poll` 等到了这条被拒读，因此「首屏短」只能来自 fill 的降级路径。
- wheel 后的 200/4 由真实后端经 `route.fetch()` 答复并回读消息数；`wheelInputsBeforePrepend = 1`，prepend 由恰好一次真实 `mouse.wheel` 触发；`__scrollInputs` 断言含 `type==='wheel'`。
- 几何：`scrollHeightBefore 5776 ≤ paneClientHeight 5776`（wheel 前首屏不可滚），`rowsBeforePrepend 20`，`olderHistory='page'`（断言）。

### AC-3 — 阴性对照

`rowsAfterPrepend 24` 等于 `seededTranscriptRowCount()`（种子全部 24 行），`olderHistory` 转 `exhausted`；fill 的失败读没有写 `hasMore`（`startAttachedLatestFill` 在 `if (!read) return` 处停止），因此 `page → exhausted` 的翻转是 wheel prepend 真实耗尽历史，不是恒真/恒假仪器。

### AC-4 — 抗假变体（真跑、留原文、逐字节还原）

- 变体 A（按 AC 字面，只短路 `onWheel` 的 `setIsUserScrolledUp(true)`/`detachedRef.current = true`，保留 `requestOlderPageOnce()`）：`exit=0`，读数与绿跑相同。**它不再是假形态**：`384188d27`（2026-12-14 00:25 +0800，晚于 AC-110 最后一次 pass）给每次 prepend restore 也加了同样的脱离写（`transcriptScrollController.ts:477-478`），因此归属不靠 wheel 的这两行也成立。
- 变体 B（实现 AC 自己写的「使 restore 结束后 mode 恒回跟随」：同时短路 wheel 支与 prepend-restore 支的脱离写）：`exit=1`，原文：
  `Error: a prepend the user asked for must leave the row where it was: the offset moved 120px over the window ([156,156,156,156,156,156,156,156,156,156,156,156])`，`expect(received).toBeLessThanOrEqual(expected)` / `Expected: <= 2` / `Received: 120`，命中 AC-110 自己的 `drift ≤ AC110_DRIFT_PX` 断言。
  readings：`driftPx 120`、`scrollTopRisePx 120`、`smallestGapPx 0`、`gapAfterRestorePx 0`、`restoreWrite [678,1042,6632]`、`scrollWritesInWindow [0,1112,6888]`、`downwardWritesInWindow [1112,6888]`。
- 还原：两份被变异文件从 `git show HEAD:` 逐字节写回，sha256 与 HEAD 一致（`transcriptScrollController.ts 4c8ce427…`、`useTranscriptScrollIntentListeners.ts 5535fe00…`）；`git status --short` 为空。
- **偏差披露**：AC-4 点名只短路 wheel 的那两行，但该锚点在 `384188d27` 之后已被第二条脱离写遮蔽；为满足 AC 的验证目的（脱离被短路 ⇒ AC-110 自己的 drift/downwardWrites 红），变体 B 把同一脱离行为的两处写入一起短路。两次实跑原文均保留在上表，不把变体 A 的绿谎报成 AC-4 的红。

### AC-5 — 没有换绿式放宽

原断言与常量一条未删未松：`AC110_DRIFT_PX=2`、`highest - before.scrollTop ≤ 1`、`smallestGap > 2`、`downwardWrites toEqual([])`、`rows 20→24`、`olderHistory` 对照、`RUN_CEILING_MS`/gate 上限；无 `test.skip`/`test.fixme`/`retries`/`repeat-each`；未用 `evaluate` 改 store 或直接设 `scrollTop`；fill 未被关闭或加测试开关，路由是页面级真实失败注入且只在 case 内安装、结尾 `unroute`。

### AC-6 — typecheck / lint

- 最终树 `npm run typecheck` exit 0；`npm run lint` exit 0（`: error ` 计数 0；warning 不判红）。
- develop 侧遗留：`scripts/task-history-goal-gate.mjs:684` 的 `notEvaluated` 无调用方，使 `npm run lint` 在本分支起点（develop `3bcbe1daf`，来自 THSR-004 提交 `1a4f5408c`）就已 exit 1。AC-6 要求 lint exit 0，故删除该死函数（行为中性，无引用；`scripts/task-history-report.test.mjs` + `scripts/task-history-validation.test.mjs` 31/31 pass）。该文件已声明进 `## Touches`。

### AC-7 / 完成记录 — 早先修复为何没挺住

见下方「完成记录」。

## 完成记录

- **早先修复为何没挺住**：三条前序任务（`gap-transcript-follow-prepend-restore-not-reattaching`、`gap-transcript-follow-ac110-case-nav-skips-boot-guard`、`gap-transcript-follow-hasmore-instrument-copy-drift`）修的是行为/仪器，且都在各自树上验过；AC-110 最后一次 pass 是 `2026-12-13T07:35:35.207Z`（treeSha `1d148555`）。`d40ee6029`（bounded older fill）在 `2026-12-14 05:06Z` 才落地，改掉「新鲜 attached-latest 短首屏」的默认行为，却一行未碰 AC-110 case（`git show d40ee6029 -- e2e/transcript-follow.spec.ts | grep AC-110` 无输出）；AC-110 直到本轮 gate 才第一次在 fill 之后被度量，于是红在夹具前置而不是任何几何断言。⛔ 不是行为回归（fill 是有自己 e2e 的有意行为），也不是本轮主检出未提交 WIP（fill 已在 HEAD/develop；主检出 plan-02 WIP 不启用 fill）。
- **落地方式**：保留 fill 与全部几何断言，把 case 锚到 fill 的真实降级路径（旧页读 503 ⇒ `fetchMore` catch ⇒ fill 停止、`hasMore` 不变），wheel 前放行，由真实手势完成 prepend；请求台账（503→200/4）与 `__scrollInputs` wheel 断言把到达路径钉住。
- **AC-4 偏差**：见 Evidence — 字面单点变异已被 `384188d27` 的第二次脱离写遮蔽；变体 B（同一脱离行为的两处写入一起短路）得到 AC 要求的红，两次原文都保留。
- **AC-6 附带修复**：删除 develop 上让 `npm run lint` 红的死函数 `notEvaluated`（`scripts/task-history-goal-gate.mjs`），已声明进 Touches 并说明理由。
- 剩余外部验证：AC-110 的 goal gate 由驱动下一轮按 `goal_ac: AC-110` 独立复跑，`.quay/gate-events.jsonl` 应见 verdict 翻转；本任务不自行宣布 goal achieved。

## Touches

- e2e/transcript-follow.spec.ts
- scripts/task-history-goal-gate.mjs (删除 develop 上无调用方的 notEvaluated，使 npm run lint exit 0)
- tasks/gap-ac110-fixture-unreachable-after-bounded-first-open-fill.md
