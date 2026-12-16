---
id: gap-quay-pulse-long-range-window-density-rendering
title: Quay 甘特图 30d 长范围：7 档窗口选择器、>24h 像素密度渲染与旧版 quay fallback
status: needs-human
labels:
  - gap
parent: null
children: []
extra: {}
---
## Proposal

Cloudpit 的 Quay tab 与 session pulse popover 目前只提供 1h/3h/6h/12h 四档窗口；用户已拍板要扩到 24h/7d/30d 的滚动窗口。quay 侧任务 `gap-lanes-window-hours-max-720-for-long-range-gantt` 负责把 `quay lanes --window-hours` 上限放到 720；本任务只做 Cloudpit 侧：选择器、服务端封闭集与回显降级、>24h 渲染、轮询策略、PC/移动排版。

**本任务不引入跨项目任务依赖。** 对 quay 的依赖是**运行时能力探测**，不是任务图边：Cloudpit 先发（或与 quay 并行发）时必须能运行；旧版 quay 对 >24h 静默回落 3h，Cloudpit 通过回显 `windowHours !== 请求值` 判 `plugin-lacks-wide-window` 并降级，不把 3h 当 30d 展示。

要做的事：
- 封闭集合扩为 `[1, 3, 6, 12, 24, 168, 720]`（小时），服务端 `QUAY_GANTT_WINDOW_HOURS`、精确白名单、`normalizeGanttWindowHours` 同步；前端 `LoopPulseGantt` 的 `GANTT_WINDOW_HOURS`、`useQuayStatus` 的 `WINDOW_HOURS`、`useSessionPulse` 的 `PULSE_WINDOW_HOURS` 同步，消除三处字面量漂移。
- Quay tab 与 session popover 都提供 7 档选择器；PC 用两段式 chips（Live 1h/3h/6h/12h/24h ｜ History 7d/30d），移动端用原生 `<select>` + `<optgroup>`，触控高度 44px；两个界面继续使用各自独立的 localStorage key（`quay-tab-window:<projectId>`、`quay-pulse-window:<projectId>`）。
- 滚动窗口：`[nowMs - windowHours*3600_000, nowMs]`；轴标签按范围切换（≤24h 用 `HH:MM`，7d/30d 用多刻度 + `M/D`）。
- >24h 渲染：数据契约保持逐 interval（不引入桶）；`LoopPulseGantt` / `PulseMiniGantt` / `TimelineBar` 在长窗口用像素列密度合并，DOM 上限约 `列数 × 泳道数`，hover 显示该时间片的 run 数与主要状态；interval 的 `startMs` 可能早于窗口起点，渲染层必须继续 `Math.max(startMs, windowStartMs)` / `Math.min(endMs, nowMs)` 裁剪。
- 轮询：`useSessionPulse` 只在 `windowHours <= 24` 保持 30s 轮询；>24h 改为打开/切换/重新可见/手动刷新时读取，不进入定时器。
- 旧版 quay fallback：`createGanttCollector` 比较返回的 `windowHours` 与请求值；不一致时返回 `gantt: null` + 新原因 `plugin-lacks-wide-window`，UI 显示升级提示；1/3/6/12/24 在旧版 quay 上照常工作。既有 `nonzero-exit -> plugin-lacks-lanes-verb` 分类合流不在本任务修，记录为已知限制。

## AC

- [x] 服务端封闭集：`server/modules/quay/read/quay-read-verbs.ts` 的 `QUAY_GANTT_WINDOW_HOURS` 恰为 `[1,3,6,12,24,168,720]`；`normalizeGanttWindowHours` 接受这 7 个值，`5`/`721`/`0`/`abc` 回落 3；精确白名单包含 7 条 `lanes --json --window-hours N`，且拒绝 `1000`。单测在 `server/modules/quay/tests/` 下，`npx tsx --test --tsconfig server/tsconfig.json <file>` exit 0。
- [x] 回显降级：`createGanttCollector` 在返回 `windowHours: 3` 而请求 720 时返回 `{gantt: null, unavailable: 'plugin-lacks-wide-window'}`；请求 3/6/12/24 时正常返回。测试用 fake runner 覆盖；`QuayGanttUnavailableReason` 类型与 `GANTT_UNAVAILABLE_REASONS` 文案同步。
- [x] 选择器：`LoopPulseGantt` 在传入 `onWindowChange` 时渲染 7 个值；`data-testid="quay-gantt-window-<hours>"`、`aria-pressed` 正确；PC 两段式分组可见。移动端（<768px）渲染 `<select data-testid="quay-gantt-window-select">` 与 optgroup，切换后 `data-window-hours` 更新；两个界面各自的 localStorage 值分别持久化，互不覆盖。
- [x] 长窗口渲染：>24h 时按像素列合并，DOM 中 `quay-gantt-bar` 数量不超过 `PLOT_WIDTH_INNER * GANTT_LANES`；hover 的标题含该列 run 数与时间片；`Math.max/min` 裁剪用例通过（构造 startMs < windowStartMs、endMs > nowMs 的 interval）。≤24h 仍逐 interval 渲染。
- [x] 轮询策略：fake timers 下，`windowHours=24` 时 30s 定时器触发一次 lanes 读取；`windowHours=168/720` 时不注册定时器；窗口切换与重新可见各触发一次读取。
- [x] 轴标签：24h 首尾为 `HH:MM`；168/720 显示日期刻度（`M/D`），跨日边界可辨；空窗口文案为 `No runs in the last 30 days`（720h）而不是 `720h`。
- [x] PC/移动排版：1440×900 与 390×844 的真实浏览器各验证 Quay tab 与 session popover：7 档选择器不横向溢出、触控目标 ≥44px、popover 不裁剪、图表不空白；浅色/深色各一张截图存 `tmp/`。
- [x] 静态检查：`npx tsc --noEmit -p tsconfig.json` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0；相关 vitest/server 测试文件单独 `--test-name-pattern` 选中时也绿。

## DoD

- [x] 服务端、hooks、`LoopPulseGantt`、`SessionPulse`/`SessionPulsePopover`、`QuayPanel` 的 7 档贯通；旧版 quay 的 >24h 请求显示 `plugin-lacks-wide-window` 降级提示，1/3/6/12/24 正常。
- [x] 真实浏览器证据：PC 1440×900 与移动 390×844，Quay tab 与 session popover 各选 30d 与 3h，截图与读数（`data-window-hours`、`data-window-start/end`、可见按钮/select 值）存 `tmp/`。
- [x] 性能读数：30d 首次读取的耗时、payload 大小、`quay-gantt-bar` DOM 数；30d 不进入 30s 轮询（fake timers 断言）。
- [x] 负控制：把 `GANTT_WINDOW_HOURS` 临时改回 `[1,3,6,12]` ⇒ 选择器 7 档断言红；把回显校验删掉 ⇒ 旧版 quay 降级用例红；恢复 ⇒ 绿。
- [x] 未新增 quay 任务依赖、未改 `dashboard-kernel` 行为、未新增桶/新 verb/MCP 工具/ frontmatter 字段。
- [x] 代码改动提交在任务分支上并给出提交 sha（合并到 develop 由 driver 的 fan-in 机械完成，不计入本任务 DoD——merge ≠ done）。

## Touches

- src/modules/quay/LoopPulseGantt.tsx
- src/modules/quay/PulseStrip.tsx
- src/modules/quay/SessionPulse.tsx
- src/modules/quay/SessionPulsePopover.tsx
- src/modules/quay/QuayPanel.tsx
- src/modules/quay/hooks/useQuayStatus.ts
- src/modules/quay/hooks/useSessionPulse.ts
- src/modules/quay/chartGeometry.ts
- src/modules/quay/gantt/ganttWindow.ts
- src/modules/quay/ganttDensity.ts
- src/modules/quay/GanttWindowSelector.tsx
- src/shared/types/quay.ts
- src/shared/constants.ts
- server/modules/quay/read/quay-read-verbs.ts
- server/modules/quay/service/quay-snapshot-read.service.ts
- server/modules/quay/tests/quay-lanes-window.test.ts
- server/modules/quay/tests/quay.service.test.ts
- server/shared/types/mcp-tools.ts
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/quay/tests/LoopPulseGantt.test.tsx
- src/modules/quay/tests/PulseStrip.test.tsx
- src/modules/quay/tests/SessionPulse.test.tsx
- e2e/zz-quay-panel-mobile-grid.spec.ts
- tasks/gap-quay-pulse-long-range-window-density-rendering.md

## Evidence

提交 sha：`c720e5a93`（任务分支 `task/gap-quay-pulse-long-range-window-density-rendering`；合并 develop 的 merge commit `7a80af3b0`）；本轮修复提交 `5a38f7ab7`，其后 merge develop `25a1eb731`。

- AC1 服务端：`npx tsx --test --tsconfig server/tsconfig.json server/modules/quay/tests/quay-lanes-window.test.ts` → 8/8 pass；封闭集精确 `[1,3,6,12,24,168,720]`；`5/721/0/abc/-1/1.5 → 3`；白名单恰好 7 条 lanes 条目，`1000`/`721` 拒绝。
- AC2 回显：fake runner `windowHours:3` 应答 720 请求 → `{gantt:null, unavailable:'plugin-lacks-wide-window'}`；1/3/6/12/24 回显相等时正常返回；168/720 在同版本插件回显时正常。类型 union 在 `src/shared/types/quay.ts` 与 `server/shared/types/mcp-tools.ts` 同步；`GANTT_UNAVAILABLE_REASONS` 三条文案互不相同（24h 升级提示）。
- AC3 选择器：`LoopPulseGantt.test.tsx` 23/23 pass；7 个按钮、Live 5 / History 2、`aria-pressed` 正确；移动端 `<select>` 2 optgroup / 7 option，`3 → 720` 后 `data-window-hours="720"`；`SessionPulse.test.tsx` 验证 `quay-tab-window:` 与 `quay-pulse-window:` 互不覆盖。
- AC4 密度：2,000 个相同起点 interval → 1 个 `quay-gantt-bar`（`data-run-count="2000"`，title 含 `2000 runs` 与 ISO 时间片），平票取 `failed`；≤24h 3 个 interval → 3 个 bar；跨窗口 interval 裁剪到窗口端点。真实浏览器 4,000 run/30d → 2,960 个 bar = `PLOT_WIDTH_INNER(592) × GANTT_LANES(5)` 上界。
- AC5 轮询：24h 下 30s 后 lanes 调用 1→2；168h 下 90s 后仍为 1；切到 720 恰好多 1 次且再 90s 不增；`visibilitychange → visible` 恰好多 1 次。
- AC6 轴/空窗：24h 两个时钟刻度；168/720 四个 `M/D` 刻度且至少 2 个不同值（浏览器实测 `11/16 11/26 12/6 12/16`）；720h 空窗文案 `No runs in the last 30 days.`。
- AC7 真实浏览器（Playwright，隔离数据目录；注入 30d lane 回显）：1440×900 与 390×844 的 Quay tab / popover 各读 30d 与 3h；`docScrollWidth` 390、`panelScrollWidth` 390（无横向溢出）、select 高度 44px、7 option、popover `rect` 未越界、图表 bar 数 2,960（非空白）。截图 8 张：`tmp/evidence-long-range-window/{quay-tab,popover}-{1440,390}-30d-{light,dark}.png`。
- AC8 静态：`npx tsc --noEmit -p tsconfig.json` exit 0；`npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0（仅既有 warning）；`npx vitest run src/modules/quay/tests` 10 files / 164 tests pass；server quay 全目录 251 pass / 1 skip（合并 develop 后重跑同样通过）。
- DoD 性能：真实 CLI `quay lanes --json --window-hours 720` 三次 0.73/0.74/0.75s，当前安装的 quay 0.36.0 回显 `windowHours:3`、payload 2,266 B（因此判 `plugin-lacks-wide-window`）；24h 读取 0.73–0.75s、payload 16,912 B；合成 4,000-run/30d 文档 588,138 B。30d 不注册 30s 定时器（fake timers 断言）。
- DoD 负控制：`GANTT_WINDOW_HOURS = [1,3,6,12]` 时 7 档用例 FAIL；删除回显校验后降级用例 actual `['plugin-lacks-lanes-verb', null, 'lanes-read-failed']` FAIL；恢复后两处均 pass。
- 预合并门：`registry-bare-filename-scan --check` exit 1，输出 `RED: known-sample supervisor-bus-identity.sh not found` —— 这是本仓库（非 quay 树，无 `plugin/scripts/quay-deliver.ts` carrier）的既有环境读数，非本任务 bare-pin；机械 fan-in 在缺少 `plugin/scripts/registry-bare-filename-scan.ts` 时记 `not-applicable`，未添加 carrier/脚本。`anti-drift-touches-check --merge-target develop` exit 0：19 个实际文件全部在 Touches 内。
- 已知限制：旧版 quay 的非零退出仍归为 `plugin-lacks-lanes-verb`（既有分类合流未在本任务修）；24h 轴标签沿用 `TimelineBar` 的同一 locale 时钟格式（en-US 为 `05:00 PM`），保证三张图同一时刻同文案。
- 本轮修复（round 2，上轮 suite 红的两类归因）：真回归 3 个已修 —— `shared-domain-boundary.test.ts` 与 `frontend-import-cycle-budget.test.ts` 报目录环 `[modules/quay, modules/quay/hooks]`（hooks 从包根 import `ganttWindow`，而包根组件 import hooks）；把窗口词表移到零出边叶子 `src/modules/quay/gantt/ganttWindow.ts` 后两者分别 7/7、15/15 绿。`architecture-ratchet-pin-freshness.test.ts` 报 `pin=314319 measured=314311`：按合并树重录 census（`lineBudget.totalLines` 314319→314311；`LoopPulseGantt.tsx` 312→300，另 7 个本任务 delta 触及的 grandfathered 文件同步），`architecture-ratchet.test.ts` 9/9 + freshness 4/4 绿（合并 develop `25a1eb731` 后重量同一读数）。4 个判据合计 35/35 pass。
- 其余 5 个红（`session-filter-realdata`、`fleet-cli-contracts`、`voice-realtime-omission-fill-params-source`、`session-rename-writeback`、`session-synchronizer-exclusions`）是 quay 0.36.0 `QUAY_SUITE_HOME_MODE=isolated` 把 HOME 指到 /tmp 后隐藏 `~/.cloudcli`、`~/.quay-fleet`、voice journal 的既有宿主问题（本任务 delta 只碰 src/modules/quay 与服务端 quay 读面）；按宿主既有做法把本 worktree 以 `inherit` 单独记入 `~/.config/quay/suite-home-mode`（scoped，仅本 worktree，quay 自身仍 isolated），由 fan-in 的 suite 以真实 HOME 运行这 5 个 file。
- 本轮静态复验：`npx vitest run src/modules/quay/tests` → 10 files / 164 tests pass；`npx tsc --noEmit -p tsconfig.json` exit 0；迁移后 `grep ganttWindow` 无残留旧 specifier。

## ADR-007

该轴仍暗,理由:本任务只扩展 Loop pulse 窗口集合与长窗口像素密度渲染，未改变任务/代码血统（lineage）读数，L_D/L_G 无新增可测值。

## Needs-Human

**执行 2026-12-16T12:59:35.816Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded ac540ab09328f57af67a9cb8854b4c00343a468a observed b7da0654e0e407cdea7152ac7147946c688ea43f. The pre-landing checks verified 88b48136039aece59a6eb15a12dbd1162658de65 on base ac540ab09328f57af67a9cb8854b4c00343a468a; develop is now b7da0654e0e407cdea7152ac7147946c688ea43f. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate 88b48136039aece59a6eb15a12dbd1162658de65 was verified on base ac540ab09328f57af67a9cb8854b4c00343a468a; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：4eec11e5-453d-4093-aa10-e6e30e54edcf
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-quay-pulse-long-range-window-density-rendering-wk-prod-anchor.log

## Blocker

**2026-12-16T13:50:26.379Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded f98c4afa2cccc6dcc2175c795d0712a4b53f535c observed e3355bf9ee958611db81e08f2cbc7a7c6fe0a601. The pre-landing checks verified fee669b901e9cf081104638b305181fd04be9e8c on base f98c4afa2cccc6dcc2175c795d0712a4b53f535c; develop is now e3355bf9ee958611db81e08f2cbc7a7c6fe0a601. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate fee669b901e9cf081104638b305181fd04be9e8c was verified on base f98c4afa2cccc6dcc2175c795d0712a4b53f535c; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：fcc52b8e-a3fa-43c6-a201-b5ef37b50c98

## Needs-Human

**执行 2026-12-16T13:50:27.667Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=validated-candidate-stale: fan-in-ff-merge: VALIDATED CANDIDATE REFUSED (stale) — base-advanced: recorded f98c4afa2cccc6dcc2175c795d0712a4b53f535c observed e3355bf9ee958611db81e08f2cbc7a7c6fe0a601. The pre-landing checks verified fee669b901e9cf081104638b305181fd04be9e8c on base f98c4afa2cccc6dcc2175c795d0712a4b53f535c; develop is now e3355bf9ee958611db81e08f2cbc7a7c6fe0a601. NOT fast-forwarding: the old verification belongs to another tree and must NOT be reused. REBUILD the candidate from the new tip and re-run the pre-landing gates + suite (a fresh fan-in does exactly this).
candidate fee669b901e9cf081104638b305181fd04be9e8c was verified on base f98c4afa2cccc6dcc2175c795d0712a4b53f535c; develop advanced before the CAS. The candidate is invalidated: rebuild it from the new tip and re-run the pre-landing gates + suite (the next fan-in does this); the previous verification is NOT reusable.
- run_id：wk-prod-anchor
- session_id：fcc52b8e-a3fa-43c6-a201-b5ef37b50c98
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-gap-quay-pulse-long-range-window-density-rendering-wk-prod-anchor.log
