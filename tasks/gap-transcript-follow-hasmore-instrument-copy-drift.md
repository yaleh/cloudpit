---
id: gap-transcript-follow-hasmore-instrument-copy-drift
title: AC-110 判据仪器的 hasMore 仍匹配已删除的文案「Scroll up to load more」：改读面板实际渲染的
  older-page 控件（稳定信号），使 prepend/restore 判据重新可测并转绿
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

`.quay/gate-events.jsonl` 里 AC-110 最后两条都是 `verdict=fail`：`2026-12-11T05:01:48.089Z`（treeSha `2dc5b04f`）与 `2026-12-11T05:03:51.881Z`（treeSha `9baa06a8`，actor `goal-cli`）。原始产物（`/home/yale/.cache/quay-e2e-tmp/quay-e2e-MLRlkU/test-results/transcript-follow-transcri-9252a-re-that-lands-at-the-bottom/error-context.md`）的失败点不是任何几何断言，而是判据自己的夹具前置：

```
Error: the first page must not be the whole transcript
expect(received).toBe(expected) // Object.is equality
Expected: true
Received: false
```

对应 `e2e/transcript-follow.spec.ts:2632` 的 `expect(fixture.hasMore, 'the first page must not be the whole transcript').toBe(true)`。在此之前 `expect(fixture.rows).toBe(AC110_FIRST_PAGE_ROWS)`（=20）已经通过，所以 seed transcript 的行数与视口前提都还在，红的只是「服务端还有更早的页」这一读数。

**机制（为什么 hasMore 恒为 false）**

`readFixture`（`e2e/transcript-follow.spec.ts:635`）用页面上是否存在旧文案 `'Scroll up to load more'` 来代表 `hasMore`：

```ts
hasMore: (pane.textContent ?? '').includes('Scroll up to load more'),
```

但这个字符串**已经没有任何组件渲染**。`2a4091df4`（`fix(chat): unify transcript scroll direction intent with the older-page dispatcher`，2026-12-09 18:34:40 +0800）把 older-page 控件改成 `src/modules/chat/transcript/ChatMessagesPane.tsx:674-693` 的：

- `t('session.messages.showingOf', …)` → 英文 `"Showing {{shown}} of {{total}} messages"`；
- `t('session.messages.loadEarlier')` → 英文 `"Load earlier messages"`。

`"Scroll up to load more"` 现在只残留在 `src/modules/i18n/locales/*/chat.json` 的 `session.scrollToLoad` 键里（已无引用）。同一次提交把同族 spec `e2e/transcript-prefetch.spec.ts:50` 的仪器同步成了 `const LOAD_EARLIER = 'Load earlier messages'`，**但漏掉了 `e2e/transcript-follow.spec.ts:635`**。于是 AC-110 在 12-09 03:49Z 还 pass，12-11 就变成了「夹具自己读不到 hasMore」的确定性红。

**为什么早先的修复没挺住（本条存在的理由）**

早先的 `gap-transcript-follow-prepend-restore-not-reattaching`（done，`goal_ac: AC-110`）落地的 `55dfad8b` 把**行为**修对了；本轮用一行仪器修正直跑 HEAD `257af25fe` 复测，行为仍在：`EXIT=0`、`1 passed (18.6s)`、读数 `{"rowsBeforePrepend":20,"rowsAfterPrepend":24,"scrollHeightBefore":5776,"paneClientHeight":5776,"gapAfterRestorePx":182,"offset0Px":458,"driftPx":0,"scrollTopRisePx":0,"smallestGapPx":302,"scrollWritesInWindow":[0],"downwardWritesInWindow":0}`。**红的是仪器，不是保证。** 但仪器把「文案」当成了契约，而 `2a4091df4` 正是改了文案——所以本条的修法必须是让仪器读**与文案解耦的稳定信号**，否则下一次 copy / i18n 改动还会把它打红。

<!-- dedup-ref -->同机制关联（记给出处，不是本任务的前提）：`gap-transcript-follow-prepend-restore-not-reattaching`（done，`goal_ac: AC-110`）是 AC-110 行为侧与 `hasMore` 仪器的出处；`gap-transcript-follow-ac110-case-nav-skips-boot-guard`（done，`goal_ac: AC-110`）是同一按 case 的启动守卫出处；`2a4091df4` 是本次文案变更的来源，`e2e/transcript-prefetch.spec.ts` 是同一提交里被同步、而本条被漏掉的那个兄弟。本条只改「hasMore 如何被读出」，不回退上述任何裁决，也不改 AC-110 的测量前提与几何断言。

**修法（最小、与文案解耦、判据断言一行不动）**

1. **`src/modules/chat/transcript/ChatMessagesPane.tsx`**：给分页 older-page 控件容器（`{hasMoreMessages && !allMessagesLoaded && (…)}` 那个 `div`，当前在 `:674` 附近）加一个稳定属性 `data-has-older-page="true"`。它由 React 状态直接决定，与 i18n / 文案 / locale 无关。
2. **`e2e/transcript-follow.spec.ts`**：`readFixture.hasMore` 改读 `pane.querySelector('[data-has-older-page]') !== null`，不再匹配任何字符串。⛔ 不得改读 `"Load earlier messages"` 文案：legacy（`!hasMoreMessages`）分支（`ChatMessagesPane.tsx:701-707`）同样渲染该按钮，会让「没有更早页」的读数假阳。
3. **同 case 阴性对照**：prepend 完成后种子 transcript 的 24 行全部加载（首屏 20 + 更早页 4），`hasMoreMessages` 变为 false，`data-has-older-page` 必须消失——在 AC-110 用例里断言 `fixture.hasMore === false`，证明新仪器能区分「还有更早页」与「没有了」。
4. **不改**：AC-110 的 `drift <= AC110_DRIFT_PX`、`highest - before.scrollTop <= 1`、`smallestGap > 2`、`downwardWrites` 为空、各常量、`-g "AC-110"` 命令、`RUN_CEILING_MS`、以及 `useTranscriptScrollIntentListeners` 的真实意图机制，一行不动。

**抗假变体（真跑、留输出、须还原）**

按 AC 记录 `expect` 已写明的假形态：把 `src/modules/chat-session/hooks/useTranscriptScrollIntentListeners.ts` 的 `onWheel` 里「朝上且仍有更早页 ⇒ 置脱离」那一支短路（例如 `if (false && direction === 'older') return;` 或注释掉 `setIsUserScrolledUp(true); detachedRef.current = true;`），使恢复结束后的 mode 恒为「跟随」⇒ 判据必须非 0，且红灯出自 AC-110 自己的断言（`driftPx > 2` 与 `downwardWritesInWindow` 非空，同 `55dfad8b` 完成记录里的 `driftPx 120` / `smallestGapPx 0` / `downwardWritesInWindow 2` 同形）。留原文后 `git checkout --` 还原并确认 `git status --short` 干净。

**已知仪表风险（如实登记）**

goal gate 的 `runAcceptance` 有 60s 硬超时；本判据修前实测整条命令 18.6s（修前绿次 15–20s），在预算内。取读数前先确认 e2e 端口 47101 / 47173 空闲（`ss -ltnp | grep -E '47101|47173'`），并在安静窗口跑，避免同 checkout 并发 playwright 共享 `test-results/` 产生 trace ENOENT。

## AC

- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"` 退出码 0，且**连续 ≥2 次**同值；每次记录 `exit=… wall=… self=[…]` 与 `git rev-parse HEAD`；读数必须包含 `driftPx ≤ 2`、`scrollTopRisePx ≤ 1`、`smallestGapPx > 2`、`downwardWritesInWindow` 为空数组。
- [x] 仪器与文案解耦且由命令自身产出：`readFixture.hasMore` 读 `[data-has-older-page]`；`grep -rn "Scroll up to load more" e2e/ src/ --include=*.ts --include=*.tsx` 只允许命中 `src/modules/i18n/locales/*`（若 locale 键也一并清理亦可，但 ⛔ 不得留下任何组件/spec 引用）；`grep -n "data-has-older-page" src/modules/chat/transcript/ChatMessagesPane.tsx e2e/transcript-follow.spec.ts` 给出两处命中。
- [x] 阴性对照成立且由同一条用例产出：prepend 完成后可见行 20 → 24（整份 24 行 transcript 已全部加载），`fixture.hasMore === false`（`[data-has-older-page]` 消失）；证明仪器能区分「还有更早页」与「没有了」，而不是恒真。
- [x] 抗假变体真跑并留输出后还原：按 Proposal 短路 `onWheel` 的脱离写入 ⇒ 判据退出码非 0，且失败原文出自 AC-110 自己的 `drift ≤ AC110_DRIFT_PX` 或 `downwardWrites` 断言（记录 `driftPx` / `smallestGapPx` / `downwardWritesInWindow`）；`git diff` 证明 AC-110 的真实断言与常量一条未删未松，无 `retries` / `repeat-each` / `test.skip` / `test.fixme`，`RUN_CEILING_MS` 与 gate 上限未改。
- [x] `npm run typecheck` 与 `npm run lint` 退出码 0（`npm run lint` = `oxlint src/ server/`；⛔ 裸 `npx oxlint` 在干净 develop 上就退出 1，不作为判据）。
- [x] 完成记录里写明「早先修复为何没挺住」：`55dfad8b` 的行为仍在（`driftPx 0` / `smallestGapPx 302`），红因是 `2a4091df4` 改掉了控件文案而 `e2e/transcript-follow.spec.ts:635` 未随同族 `e2e/transcript-prefetch.spec.ts:50` 一起更新；⛔ 不得写成「行为回归」。

## DoD

真实落地判据：不是「仪器改一行、跑绿一次」。要求在真实实例（vite + 后端，隔离数据目录）上由 AC-110 命令驱动真实浏览器走完：首屏不可滚的真实视口、真实 `mouse.wheel` 向上翻页、真实 prepend 与 anchor 恢复、此后 2s 内一次真实的就地增长，以及布局与 ResizeObserver 回调之后的逐帧采样——命令**可重复地**退出 0（连续 ≥2 次，读数逐字段同值），且 `hasMore` 由 `ChatMessagesPane` 通过 `data-has-older-page` 暴露的稳定信号读出，不再依赖任何 i18n 文案。阴性对照（prepend 后 hasMore 转 false）与抗假变体（短路脱离 ⇒ 红）都要真跑、留原文、并逐字节还原；AC-110 在驱动器下一轮经 `goal_ac: AC-110` 独立核验时由红翻绿（`.quay/gate-events.jsonl` 可见 verdict 翻转）。

⛔ 换绿禁令：不得把 `hasMore` 改成恒 true、不得删掉这条前置断言、不得用 `evaluate` 直接改 store 或直接设 scrollTop 冒充手势、不得放宽 `drift` / `smallestGap` / `downwardWrites` 断言、不得抬 `RUN_CEILING_MS` 或 gate 上限。

L_D 该轴仍暗，理由：本任务只改转录面板的测试可观测信号与 e2e 夹具，不新增领域数据能力，没有可读的数据轴读数。

L_G 该轴仍暗，理由：同上；读数是浏览器里的像素几何与控件存在性，不是生成质量轴读数，目标层判据仍由 GOAL-004 的其余判据承担。

## Completion

- **仪器与文案解耦**：`readFixture.hasMore` 改读 `pane.querySelector('[data-has-older-page]') !== null`；`ChatMessagesPane` 的 older-page 控件（`hasMoreMessages && !allMessagesLoaded` 分支）由 React 状态直接渲染 `data-has-older-page="true"`。`grep -rn "Scroll up to load more" e2e/ src/ --include=*.ts --include=*.tsx` ⇒ 0 命中（locale JSON 键 `session.scrollToLoad` 未动，AC 允许）；`grep -n "data-has-older-page" src/modules/chat/transcript/ChatMessagesPane.tsx e2e/transcript-follow.spec.ts` ⇒ 恰好 2 处。
- **判据连续 2 次同值绿**（`npx playwright test e2e/transcript-follow.spec.ts -g "AC-110"`，实现提交 `2eac8c8ae`，HEAD `c82e384d1` 为基线）：run1 `exit=0 wall=20s`，run2 `exit=0 wall=19s`。两次读数逐字段同值：`{"rowsBeforePrepend":20,"rowsAfterPrepend":24,"scrollHeightBefore":5776,"scrollHeightAfterPrepend":6616,"paneClientHeight":5776,"gapAfterRestorePx":182,"offset0Px":458,"driftPx":0,"scrollTopRisePx":0,"smallestGapPx":302,"scrollWritesInWindow":[0],"downwardWritesInWindow":0}`。
- **阴性对照（同一条用例内）**：prepend 后 `rows 20 → 24`（= seed 的全部 24 行），`afterPrepend.hasMore === false`（marker 消失）；断言在 AC-110 用例内并通过。
- **抗假变体真跑并还原**：临时注释 `useTranscriptScrollIntentListeners.ts` `onWheel` 的 `setIsUserScrolledUp(true); detachedRef.current = true;`（保留 `requestOlderPageOnce()` 以仍能 prepend），`exit=1 wall=22s`，失败原文出自 AC-110 自己的 `drift` 断言：`driftPx:120`、`smallestGapPx:0`、`downwardWritesInWindow:2`（与 `55dfad8b` 记录同形）。`git checkout --` 还原后 `git status --short` 只余本任务两文件修改；AC-110 断言/常量（`AC110_DRIFT_PX=2` 等）与 `RUN_CEILING_MS` 一条未改，无 `retries` / `repeat-each` / `test.skip` / `test.fixme`。
- **早先修复为何没挺住**：`55dfad8b` 的行为仍在（本轮读数 `driftPx 0` / `smallestGapPx 302`），**不是行为回归**。红因是 `2a4091df4` 把 older-page 控件文案改成 `session.messages.showingOf` / `session.messages.loadEarlier`，同族 `e2e/transcript-prefetch.spec.ts:50` 的仪器随提交更新为 `'Load earlier messages'`，而 `e2e/transcript-follow.spec.ts:635` 仍匹配已删除的 `'Scroll up to load more'`。
- **静态门**：`npm run typecheck` exit=0；`npm run lint` exit=0。

## Touches

- e2e/transcript-follow.spec.ts
- src/modules/chat/transcript/ChatMessagesPane.tsx
- tasks/gap-transcript-follow-hasmore-instrument-copy-drift.md

## Blocker

**2026-12-11T15:48:59.535Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 871→874 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：13693055-2ee0-48fe-9bce-4890db79cc7d
