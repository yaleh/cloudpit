---
id: gap-transcript-row-measurement-state
title: 分离 transcript 行的挂载状态与真实几何测量状态
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

MCP 真实 Chromium 观测确认：row anchor `a63bbeea-edae-4f81-a352-d710f8577f88_0` 曾有约 3231px 的真实测量/占位高度；重新进入 LazyMessageRow observer 范围时，React 子树先挂载为约 240px，随后 `content-visibility:auto` 子树才恢复约 3231px。`overflow-anchor:auto` 时，约 2817px 的高度收缩伴随约 2817px 的 scrollTop 补偿；临时 `overflow-anchor:none` 时行高切换仍发生，只是不再有相同的 offset 补偿。具体用户 row ID 仅作既有真实对象的 finding 证据，自动化回归须使用仓库可重复生成的稳定 fixture，不依赖用户会话。

责任边界应明确为：`useLazyRowObserver` 只决定内容是否接近 viewport；`LazyMessageRow`（或其窄几何 helper）拥有行几何状态、最近一次可信实测高度和 placeholder/mount 交接；`ChatMessagesPane` 的估算器只消费可信的几何读数；scroll controller 继续拥有 viewport intent 和 scrollTop 写入，不用 scroll anchoring 补偿来掩盖行盒失稳。当前 `isMounted || measuredHeight !== null` 会把「mounted」直接作为 `data-row-measured`，而离开时只要 wrapper 有 child 就读取 offsetHeight；这与 child 仍被 CSS intrinsic size 跳过的状态不相容。

实现先建立显式的未测估算占位、已有真实测量的占位、mounted-pending-layout、mounted-confirmed-layout 状态。已有真实高度 H 的行在重新挂载且 CSS 尚未提供可信真实布局时，稳定 wrapper 必须继续贡献至少 H；不得把 contain-intrinsic-size 的 240px fallback 写回为真实测量或让内容高度估算器采纳它。只在浏览器证据确认子树真实布局已就绪后更新 H / estimator。实现可在共享 row 边界保留 last-known geometry，或消除 JS lazy mount 下第二层 CSS geometry substitution；由真实 Chromium 读数选择，不能以扩大 observer margin 或关闭 `overflow-anchor` 代替修复。

<!-- dedup-ref -->相关但不同机制的 `gap-transcript-first-open-geometry-settle` 已完成首开迟到几何后的底部定位；本任务只处理已渲染 transcript 中行的 lazy remount / measurement provenance / content-visibility 几何契约，不重做初次 settle、SessionStore 分页或 scroll controller。

## Plan

1. 在 LazyMessageRow 的行状态边界明确分开 mount visibility 与可信几何 measurement；让 wrapper 对已测行在 pending-layout 过渡期间保留 last-known height。只把已确认的真实布局高度写回测量缓存，估算模型不消费 CSS skipped intrinsic height。将 `data-row-measured`（或等价显式状态）定义为缓存/当前几何 provenance，而不是“React child 存在”。
2. 用真实 Chromium 先重放 fixture row 的 enter/leave：收集 anchor ID、observer enter/leave、mounted 状态、placeholder/child/wrapper 高度、rect、scrollHeight、scrollTop、真实用户输入、应用 setter 调用栈、history request/restore 事件。增加自动化回归钉住修前因果与修后不变量。
3. 同一浏览器测试对同一 fixture row 执行匹配输入的临时 `overflow-anchor:auto` 与 `none` 诊断臂，记录几何和 offset 变化；在 finally 中恢复 `auto`。诊断臂只解释浏览器补偿贡献，不决定产品行为通过与否，也不得把 `none` 写入产品 CSS。
4. 增加 reader 已向上脱离的交互臂、稳定高度负控和真实内容长高正控；保留现有分页和 scroll ownership 语义，并更新 lazy-loading 架构说明以记录唯一行几何 owner 与 measured 状态契约。

## AC

- [x] `npx playwright test e2e/transcript-follow.spec.ts -g "row geometry measurement provenance"` 在真实应用路由及真实 Chromium 上退出码为 0。使用稳定 seeded fixture 的长 assistant row（不是用户私有 session id），采集该 row anchor ID 的 observer enter/leave、mounted 状态、placeholder height、子树/wrapper `getBoundingClientRect()`、scrollHeight、scrollTop、真实 wheel/touch 输入、每次应用 scrollTop setter 及调用栈、messages 请求与 restore 事件；日志能按时间区分 browser anchoring/clamp、应用写入、用户输入和 row 几何变化，截图不能单独承担归因。
- [x] 同一真实浏览器用例断言：一行先有可信真实高度 H（H 显著大于该 row 的 CSS intrinsic fallback），再离开 observer 成为 H 占位；重新 enter 且 mounted child 仍是 CSS skipped/intrinsic 状态时，wrapper 在过渡帧始终 `height >= H - 1px`，不出现 `H -> intrinsicFallback -> H` 塌陷。只有真实布局确认后才可用新真实高度更新 H。
- [x] `npx vitest run src/modules/chat/tests/lazyMessageRow.test.tsx src/modules/chat/tests/contentHeightModel.test.ts` 退出码为 0；新增断言证明 `mounted-pending-layout` / skipped intrinsic height 不会置真 `data-row-measured` 的真实测量语义、不更新 row height cache，也不会作为 measured sample 进入 `nextPxPerMessage`；已有真实测量占位仍参与 estimator，未测估算占位仍不参与。
- [x] 同一 e2e 通过真实 wheel-up 让 reader 离开底部，再触发目标行 enter/leave 与后续真实行内容增长；断言既有可见阅读锚点 viewport-relative top 漂移不超过 2 CSS px，且没有自动 scrollTop write 把 reader 拉回底部。正控须证明用户明确滚回底部后 follow 仍可工作。
- [x] 同一真实 Chromium run 包含临时 `overflow-anchor:auto` / `none` 两臂，目标 row 与操作序列相同；两臂均记录目标行 height、scrollHeight、scrollTop、gap 及 setter。`none` 臂只作诊断日志，不参与产品行为通过判定；无论测试通过或失败，finally 必须恢复 computed `overflow-anchor:auto`，并断言恢复成功。产品源码不得新增/保留针对 transcript pane 的 `overflow-anchor:none` 修复。
- [x] 同一 e2e 包含负控与正控：负控对真实高度稳定的短 row 重复离开/进入，wrapper 高度变化不超过 1px 且 measured cache 不变；正控在 row 已真实布局后使其内容实际长高至少 200px，新的真实高度最终被接纳，且 reader detached 时不触发回底写入。
- [x] `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`、上述三个 Vitest 文件、上述真实 Chromium e2e、`npm run typecheck` 均退出码为 0；`docs/architecture/04-message-store-and-lazy-loading.md` 描述挂载与测量 provenance 分离、CSS skipped intrinsic 不是实测值、以及 scroll controller 不负责修补 row geometry 的最终边界。

## DoD

真实落地 bar 是一条可复跑的 Chromium 因果记录和回归：稳定 fixture 的同一 row anchor 曾可重现“已测高占位 → remount intrinsic fallback → 真实布局”转换；修复后过渡期间保留 last-known geometry，且估算器不会把 CSS skipped 值作为真实测量。真实用户向上阅读、明确回到底部、稳定高度负控、实际内容长高正控均通过。overflow-anchor A/B 仅记录诊断并在所有路径恢复 auto；用户 session row ID 仅保留为 Finding，不写入自动化夹具。所有提交限于 Touches，SessionStore/page-size/分页协议和 scroll controller 架构保持既有边界。

## Touches

- src/modules/chat/transcript/LazyMessageRow.tsx
- src/modules/chat/transcript/ChatMessagesPane.tsx
- src/index.css
- src/modules/chat/tests/lazyMessageRow.test.tsx
- src/modules/chat/tests/contentHeightModel.test.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- docs/architecture/04-message-store-and-lazy-loading.md
- tasks/gap-transcript-row-measurement-state.md

## ADR-007 架构暗轴

该轴仍暗,理由:本任务只改 transcript 行的挂载/测量几何契约与真实 Chromium 回归,不改变模块依赖图、包边界或架构棘轮读数,故无 L_D/L_G 数值可记录.

## Blocker

**2026-12-13T18:04:02.067Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat/transcript/ChatMessagesPane.tsx 853→857 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx,server/shared/tests/architecture-ratchet.test.ts,src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：de5fa038-7078-4943-9ef7-cae80aa29168
