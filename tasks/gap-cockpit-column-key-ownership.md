---
id: gap-cockpit-column-key-ownership
title: P0 cockpit 右栏键盘所有权：session 区聚焦时 ArrowUp/Down 原生滚动，仅列内/无焦点时导航卡片
status: ready
labels:
  - gap
  - P0
  - defect
  - cockpit
parent: null
children: []
extra:
  schema: execution
---
## Proposal

宽屏 session 页面上，transcript 聚焦后 `ArrowUp`/`ArrowDown` 完全不滚动；`PageUp`/`PageDown` 正常。实测（会话 `2b19a650-a90a-4240-9b86-f4795a83acc9`，1440×900，cockpit 列启用）：

- transcript 聚焦，`ArrowDown`：`scrollTop 8846 → 8846`，事件 capture 阶段 `defaultPrevented=false`，bubble 阶段 `true`。
- `ArrowUp`：`scrollTop 8846 → 8846`，bubble `defaultPrevented=true`。
- `PageDown`：`8846 → 9421`；`PageUp`：`9421 → 8846`；两者均未 prevented。
- 780×900（cockpit 布局 `hidden`）`ArrowDown`：`11261 → 11301`，正常。
- 1440×900 把列折叠（`cockpit.column.v1={\"expanded\":false}`，`rowChildren=1`）后 `ArrowDown`：`11845 → 11845`，仍被 prevented。

根因是按键所有权，不是 transcript 的滚动逻辑。`ProjectWorkspaceShell.tsx:32` 在每个 session 页面外包 `CockpitColumnProvider`，`CockpitColumn.tsx:70-83` 因此挂载全局 window keydown；`cockpitColumnController.ts` 的 `handleKey`（`:414-435`）只检查 `snapshot.layout === 'hidden'`、`Escape` 和 `isEditableFocused()`，随后在 `ArrowDown/ArrowUp` 分支调用 `selectCard` 并返回 `true`，`CockpitColumn.tsx:78` 随即 `preventDefault()`。`isEditableFocused` 最终走 `src/shared/utils/editableTarget.ts:9-18`，只认 `INPUT/TEXTAREA/SELECT/contentEditable`；transcript pane 是带 `tabIndex` 的 `div`，不算 editable，于是被 cockpit 当成“可以抢键”的焦点。两个独立缺陷：

1. 右栏展开时（`layout !== 'hidden'`），即使焦点在 `[data-workspace-session-area]`（transcript/composer/header），方向键也被拿去移动卡片选择。
2. 右栏折叠时 controller 仍不检查 `snapshot.expanded`，`rowChildren=1` 的情况下继续吞 ArrowUp/Down；`CockpitColumn` 组件本身在折叠时返回 `null`，但 `useCockpitColumnKeys` 挂在 provider 上，照常监听。

目标：把 keyboard ownership 收窄到“右栏确实拥有焦点”时才处理。session 区聚焦时 ArrowUp/Down 完全交回浏览器原生滚动；列内聚焦时方向键仍导航卡片；780px `layout='hidden'` 行为不变；PageUp/PageDown 本就未被消费，需用测试钉住。`useCockpitKeyboard.ts`（完整 `/cockpit` 页面）只审计，若同样缺少焦点所有权规则则套用同一 helper，否则不改其行为。

<!-- dedup-ref --> 与已创建的滚动任务机制不同：`gap-transcript-native-scroll-default` 管 `scrollTop` 写入/原生锚定，本条管 keydown 被谁消费；`gap-older-history-*` 管旧历史分页与反馈。已确认 `gap-cockpit-column-key-ownership` 空闲后写入。`mobileHeaderCockpitEntry.test.tsx` 为共享回归夹具，本条只加断言不重构入口。

## Plan

1. 在 `src/shared/utils/editableTarget.ts` 增加一个通用的“焦点区域内”判据（例如 `isWithinTarget(target, containerSelector)`），与 `isEditableTarget` 同处；不新增共享文件，避免触发新文件棘轮。
2. `CockpitColumn.tsx` 的 `useCockpitColumnKeys`：调用 controller 前先判所有权——`event.target` 或 `document.activeElement` 命中 `[data-workspace-session-area]` 时直接返回；`isEditableTarget` 仍返回；仅当 `snapshot.expanded && layout !== 'hidden'` 且焦点在 `[data-cockpit-column-root]` 内、或 `document.activeElement === document.body`（无其他焦点所有者）时才把键交给 controller。给列根节点补 `data-cockpit-column-root`。
3. `cockpitColumnController.handleKey`：增加 `!snapshot.expanded` 早退（与 `layout === 'hidden'` 同一条），使控制器即使被误调用也不会在折叠时消费方向键；其余 Enter/Backspace/ArrowLeft/Right 分支同样受该早退保护。
4. 审计 `useCockpitKeyboard.ts`：完整 `/cockpit` 页面没有 session 区，方向键导航合理；若其全局探针在存在滚动/输入表面时也抢键，按同一所有权规则收窄，并在 Evidence 记录审计结论。
5. 测试三层：
   - 单元：`cockpitColumnController.test.ts` —— `expanded=false` / `layout='hidden'` / editable 聚焦时 `handleKey('ArrowDown')` 返回 `false` 且不 `selectCard`；`expanded=true` 非 editable 时仍选下一张卡。
   - 组件：`CockpitColumn.test.tsx` —— 渲染 provider + `[data-workspace-session-area]` 内可聚焦滚动容器；从该容器派发 ArrowDown，断言未 `preventDefault`、`selectCard` 未被调用；从列内卡片派发，断言 prevented 且选中变化。
   - 真实浏览器：`e2e/cockpit-column-layout.spec.ts` 覆盖 1440×900 展开/折叠与 780×900 `hidden`。
6. 用页面内 window bubble 探针记录 `defaultPrevented` 与 `scrollTop` 前后值，写入 `docs/evidence/cockpit-key-ownership/readings.json` 并附截图；避免只凭“看起来能滚”判定。
7. 回归：既有 `CockpitColumn`/`cockpitColumnController`/`mobileHeaderCockpitEntry` 测试与 `/cockpit` 页面键盘测试保持绿；不修改 `transcriptScrollController`、`useTranscriptScrollIntentListeners` 或分页协议。

## AC

- [x] 单元：`npx vitest run src/modules/cockpit/tests/cockpitColumnController.test.ts` 退出 0，新增用例覆盖 `expanded=false`、`layout='hidden'`、editable 聚焦三种 `handleKey` 拒绝路径，以及 `expanded=true` 时 ArrowDown/ArrowUp 仍选中相邻卡片；打印每条的 `returned` 与 `selectedCardId` 读数后再断言。
- [x] 组件：`npx vitest run src/modules/cockpit/tests/CockpitColumn.test.tsx` 退出 0：焦点在 `[data-workspace-session-area]` 内的 transcript 容器时，window keydown 的 `defaultPrevented=false` 且 controller 未收到 ArrowUp/ArrowDown；焦点在列内卡片或输入框时，ArrowDown/ArrowUp 被消费并改变选中卡片（列内可聚焦控件 = 卡片/列控件；列内 textarea 按 Plan 步骤 2 的 `isEditableTarget` 契约保留按键，见 Evidence）；折叠（`expanded=false`）状态下从任意位置按方向键均不被消费。
- [x] 真实浏览器（1440×900，展开与折叠各一轮）：transcript 聚焦后 ArrowDown/ArrowUp 使 `scrollTop` 变化，window bubble 探针读到 `defaultPrevented=false`；PageUp/PageDown 同样变化且从未被 prevented；焦点在列内卡片时 ArrowDown/ArrowUp 仍导航卡片且 `defaultPrevented=true`；镜头/读数写入 `docs/evidence/cockpit-key-ownership/`。
- [x] 真实浏览器（780×900，`layout='hidden'`）ArrowDown/ArrowUp/PageUp/PageDown 均原生滚动且未被 prevented，与修复前读数一致；`CockpitColumn` 不渲染，无新增 DOM。
- [x] 审计 `useCockpitKeyboard.ts` 并在 Evidence 写明结论（改或明确不改）；`npx vitest run src/modules/project-workspace/tests/mobileHeaderCockpitEntry.test.tsx src/modules/cockpit/tests/CockpitColumn.test.tsx src/modules/cockpit/tests/cockpitColumnController.test.ts` 退出 0；`npm run typecheck` 退出 0。
- [x] 未修改 `src/modules/chat-session/scroll/*`、`src/modules/chat/transcript/ChatMessagesPane.tsx` 的分页/滚动行为；既有 cockpit 卡片导航、`/cockpit` 页面方向键与移动端入口测试保持绿。

## DoD

在真实浏览器上证实：宽屏 session 页面无论右栏展开还是折叠，transcript 聚焦时 ArrowUp/Down 都走浏览器原生滚动且不被 `preventDefault`，PageUp/PageDown 保持；焦点在 cockpit 列内时方向键仍导航卡片；780px `layout='hidden'` 不回归。单元、组件、真实浏览器三层判据都有可重放的命令与读数；`docs/evidence/cockpit-key-ownership/` 保留 `scrollTop` 前后值、`defaultPrevented`、焦点元素与截图。提交树通过 `npm run typecheck`、scoped vitest 与 `e2e/cockpit-column-layout.spec.ts`；不修改滚动控制器或分页协议，不降低既有 cockpit 键盘判据；审计 `useCockpitKeyboard.ts` 的结论写进 Evidence。

## Touches

- tasks/gap-cockpit-column-key-ownership.md (self)
- src/modules/cockpit/workspace/CockpitColumn.tsx
- src/modules/cockpit/derive/cockpitColumnController.ts
- src/modules/cockpit/workspace/hooks/useCockpitKeyboard.ts
- src/shared/utils/editableTarget.ts
- src/modules/cockpit/tests/cockpitColumnController.test.ts
- src/modules/cockpit/tests/CockpitColumn.test.tsx
- src/modules/project-workspace/tests/mobileHeaderCockpitEntry.test.tsx
- e2e/cockpit-column-layout.spec.ts
- playwright.config.ts
- docs/evidence/cockpit-key-ownership/ (new)

## Evidence

实现（提交 `aefec827d`，分支 `task/gap-cockpit-column-key-ownership`）：

- `editableTarget.ts` 新增 `isWithinTarget(target, containerSelector)`（`closest`，区域含后代）。
- `CockpitColumn.tsx` 的 `useCockpitColumnKeys` 先判所有权：`layout==='hidden' || !expanded` 直接返回；target/activeElement 在 `[data-workspace-session-area]` 内返回；editable 返回；仅 `[data-cockpit-column-root]` 内或无焦点所有者（body）才交 controller。列根 `<aside>` 增加 `data-cockpit-column-root`；新增 `CockpitColumnKeyListener` 使判据挂载同一 hook。
- `cockpitColumnController.handleKey` 增加 `!snapshot.expanded` 早退。
- 未改 `src/modules/chat-session/scroll/*` 或 `ChatMessagesPane.tsx`（`git diff --name-only` 无这些路径）。

单元读数（`npx vitest run src/modules/cockpit/tests/cockpitColumnController.test.ts`，18 passed）：

- `[collapsed] layout=squeeze expanded=false returned=false selectedCardId=c1 before=c1`（`selectCard` 未被调用）
- `[hidden] layout=hidden expanded=false returned=false selectedCardId=c1 before=c1`
- `[editable] focused=TEXTAREA returned=false selectedCardId=c1 before=c1`
- `[expanded] start=c1 ArrowDown returned=true selected=c2 ArrowUp returned=true selected=c1`

组件读数（`npx vitest run src/modules/cockpit/tests/CockpitColumn.test.tsx`，25 passed）：

- `[session-area] [{"key":"ArrowDown","defaultPrevented":false},{"key":"ArrowUp","defaultPrevented":false},{"key":"PageDown","defaultPrevented":false},{"key":"PageUp","defaultPrevented":false}] selectedCardId=c1`
- `[column] [{"key":"ArrowDown","defaultPrevented":true},{"key":"ArrowUp","defaultPrevented":true}] afterDown=c2 afterUp=c1`
- `[body] defaultPrevented=true selectedCardId=c2`
- `[collapsed] [{"key":"ArrowDown","defaultPrevented":false},{"key":"ArrowUp","defaultPrevented":false}] selectedCardId=c1`
- `[column-input] defaultPrevented=false selectedCardId=c1`（列内 textarea 保留按键，Plan 步骤 2 的既有 `isEditableTarget` 契约）

真实浏览器（`npx playwright test e2e/cockpit-column-layout.spec.ts`，2026-12-15，`5 passed (34.2s)`；fixture 用 debug-agent clock 写入一条长 assistant 回答使 transcript 可滚动；bubble 探针在 app listener 之后注册）：

- 1440×900 展开，transcript 聚焦：`ArrowDown 0→40`、`ArrowUp 1407→1367`、`PageDown 1367→1976`、`PageUp 1407→798`，四条 `defaultPrevented=false`。
- 1440×900 展开，焦点在列内（`cockpit-column-collapse`）：`ArrowDown` `fixture:need→fixture:stuck`、`ArrowUp` 回 `fixture:need`，两条 `defaultPrevented=true`。
- 1440×900 折叠：`ArrowDown 0→40`、`ArrowUp 1189→1149`，均未 prevented；body 无焦点时按 `ArrowDown` 也 `defaultPrevented=false`。
- 780×900：stored intent `{"expanded":true}`，`[data-testid="cockpit-column"]` 与 `[data-cockpit-column-root]` 均为 0；`ArrowDown 0→40`、`ArrowUp 2343→2303`、`PageDown 0→609`、`PageUp 2343→1734`，均未 prevented。
- 读数与截图：`docs/evidence/cockpit-key-ownership/readings.json`、`1440-expanded-transcript-focused.png`、`1440-expanded-column-focused.png`、`1440-collapsed-transcript-focused.png`、`780-hidden-transcript-focused.png`。

审计 `useCockpitKeyboard.ts`：**不改**。`/cockpit` 独立页没有 `[data-workspace-session-area]`，方向键导航是该页的既有交互；其 textarea 已由 `isEditableTarget` 早退保留按键。完整结论见 `docs/evidence/cockpit-key-ownership/audit-useCockpitKeyboard.md`。

回归：`npx vitest run src/modules/project-workspace/tests/mobileHeaderCockpitEntry.test.tsx src/modules/cockpit/tests/CockpitColumn.test.tsx src/modules/cockpit/tests/cockpitColumnController.test.ts` → 3 files / 53 tests passed；`CockpitStage.test.tsx`、`CockpitOverlay.test.tsx`、`cockpitRouting.test.ts` → 63 tests passed；`npm run typecheck` 退出 0。

- 该轴仍暗,理由:本条只改键盘所有权与测试/证据，不移动架构层、不改导入图（仅同文件新增一个共享 helper），因此没有可量化的 L_D/L_G 读数。