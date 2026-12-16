---
id: gap-quay-pulse-long-range-window-density-rendering
title: Quay 甘特图 30d 长范围：7 档窗口选择器、>24h 像素密度渲染与旧版 quay fallback
status: ready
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

- [ ] 服务端封闭集：`server/modules/quay/read/quay-read-verbs.ts` 的 `QUAY_GANTT_WINDOW_HOURS` 恰为 `[1,3,6,12,24,168,720]`；`normalizeGanttWindowHours` 接受这 7 个值，`5`/`721`/`0`/`abc` 回落 3；精确白名单包含 7 条 `lanes --json --window-hours N`，且拒绝 `1000`。单测在 `server/modules/quay/tests/` 下，`npx tsx --test --tsconfig server/tsconfig.json <file>` exit 0。
- [ ] 回显降级：`createGanttCollector` 在返回 `windowHours: 3` 而请求 720 时返回 `{gantt: null, unavailable: 'plugin-lacks-wide-window'}`；请求 3/6/12/24 时正常返回。测试用 fake runner 覆盖；`QuayGanttUnavailableReason` 类型与 `GANTT_UNAVAILABLE_REASONS` 文案同步。
- [ ] 选择器：`LoopPulseGantt` 在传入 `onWindowChange` 时渲染 7 个值；`data-testid="quay-gantt-window-<hours>"`、`aria-pressed` 正确；PC 两段式分组可见。移动端（<768px）渲染 `<select data-testid="quay-gantt-window-select">` 与 optgroup，切换后 `data-window-hours` 更新；两个界面各自的 localStorage 值分别持久化，互不覆盖。
- [ ] 长窗口渲染：>24h 时按像素列合并，DOM 中 `quay-gantt-bar` 数量不超过 `PLOT_WIDTH_INNER * GANTT_LANES`；hover 的标题含该列 run 数与时间片；`Math.max/min` 裁剪用例通过（构造 startMs < windowStartMs、endMs > nowMs 的 interval）。≤24h 仍逐 interval 渲染。
- [ ] 轮询策略：fake timers 下，`windowHours=24` 时 30s 定时器触发一次 lanes 读取；`windowHours=168/720` 时不注册定时器；窗口切换与重新可见各触发一次读取。
- [ ] 轴标签：24h 首尾为 `HH:MM`；168/720 显示日期刻度（`M/D`），跨日边界可辨；空窗口文案为 `No runs in the last 30 days`（720h）而不是 `720h`。
- [ ] PC/移动排版：1440×900 与 390×844 的真实浏览器各验证 Quay tab 与 session popover：7 档选择器不横向溢出、触控目标 ≥44px、popover 不裁剪、图表不空白；浅色/深色各一张截图存 `tmp/`。
- [ ] 静态检查：`npx tsc --noEmit -p tsconfig.json` exit 0；`npx oxlint src/modules/quay server/modules/quay` exit 0；相关 vitest/server 测试文件单独 `--test-name-pattern` 选中时也绿。

## DoD

- [ ] 服务端、hooks、`LoopPulseGantt`、`SessionPulse`/`SessionPulsePopover`、`QuayPanel` 的 7 档贯通；旧版 quay 的 >24h 请求显示 `plugin-lacks-wide-window` 降级提示，1/3/6/12/24 正常。
- [ ] 真实浏览器证据：PC 1440×900 与移动 390×844，Quay tab 与 session popover 各选 30d 与 3h，截图与读数（`data-window-hours`、`data-window-start/end`、可见按钮/select 值）存 `tmp/`。
- [ ] 性能读数：30d 首次读取的耗时、payload 大小、`quay-gantt-bar` DOM 数；30d 不进入 30s 轮询（fake timers 断言）。
- [ ] 负控制：把 `GANTT_WINDOW_HOURS` 临时改回 `[1,3,6,12]` ⇒ 选择器 7 档断言红；把回显校验删掉 ⇒ 旧版 quay 降级用例红；恢复 ⇒ 绿。
- [ ] 未新增 quay 任务依赖、未改 `dashboard-kernel` 行为、未新增桶/新 verb/MCP 工具/ frontmatter 字段。
- [ ] 代码改动提交在任务分支上并给出提交 sha（合并到 develop 由 driver 的 fan-in 机械完成，不计入本任务 DoD——merge ≠ done）。

## Touches

- src/modules/quay/LoopPulseGantt.tsx
- src/modules/quay/PulseStrip.tsx
- src/modules/quay/SessionPulse.tsx
- src/modules/quay/SessionPulsePopover.tsx
- src/modules/quay/QuayPanel.tsx
- src/modules/quay/hooks/useQuayStatus.ts
- src/modules/quay/hooks/useSessionPulse.ts
- src/modules/quay/chartGeometry.ts
- src/shared/types/quay.ts
- src/shared/constants.ts
- server/modules/quay/read/quay-read-verbs.ts
- server/modules/quay/service/quay-snapshot-read.service.ts
- server/modules/quay/tests/quay-lanes-window.test.ts
- src/modules/quay/tests/LoopPulseGantt.test.tsx
- src/modules/quay/tests/PulseStrip.test.tsx
- src/modules/quay/tests/SessionPulse.test.tsx
- tasks/gap-quay-pulse-long-range-window-density-rendering.md
