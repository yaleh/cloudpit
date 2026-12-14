---
id: gap-input-outline-short-window-newer-extension
title: InputOutline 跳转的短 transcript 窗口应可继续延伸并填补视口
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

InputOutline 跳转通过 `loadWindowAround` 读取目标前后各 40 条并将阅读器留在 detached window。消息投影会把连续 work rows 分组/折叠，因此 held window 实际绘制后可能短于 pane；如果 `scrollHeight <= clientHeight`，现有 `loadNewerMessages` 只在 detached reader 到达 held window 底部时触发，而没有 overflow 就无法滚到底部，导致视口留下大块空白且后续内容不可达。修复应在短窗口且确有较新消息时提供显式或自动的有界 newer-content 延伸，不展开 work segment，不读取整份 transcript，并在分页期间保留被选 input 的 viewport-relative anchor。

真实浏览器观察曾出现 earliest input 跳转后 pane `scrollTop=0`、`scrollHeight=clientHeight=676`，DOM 仅有该 user row 和一个代表约 38 条消息的折叠 work segment；关闭 outline 后空白仍在。该证据只描述短 held window 的症状。另一次当前 UI 的 Scroll to bottom 在 detached window 上得到 `scrollTop=0`、`scrollHeight=676`、1 row 且按钮消失，不能据此假定它到达了真实 conversation tail；实现与验收必须显式证明 tail 身份和实际到达。使用仓库稳定 fixture，禁止将真实用户 session id 写入自动化测试。

<!-- dedup-ref -->本任务与已完成的 `gap-transcript-row-measurement-state`（行 remount 的测量/占位几何）及 `gap-transcript-first-open-geometry-settle`（首次打开的几何 settle）相关但机制不同：本任务只处理 jump around-window 的 newer-content 读取入口、detached window 到真实 tail 的导航及 outline overlay 不触发隐藏读取；不以行高修复或初始 settle 代替内容分页。

实现保持 detached reader 对其 held window 的所有权；newer reads 使用明确的 offset/limit 和有限总读取上限，直至可读内容足以填充 pane 或确认已到实际 conversation tail。已有 older paging、prepend anchor restore 和 `mounted-pending-layout` row-geometry 行为继续作为独立控制，不混为 newer-window 加载机制。

## AC

- [ ] 真实 Chromium ChatInterface 路由使用稳定、可重复 seed 的 transcript fixture，验证 InputOutline 跳转 earliest、middle、latest 三个 input；至少一个目标周围包含短 around-window 和一个默认折叠、含大量 work rows 的 segment。记录目标 anchor、held-window 边界、可见 rows、pane `scrollTop/scrollHeight/clientHeight` 及历史请求，不使用真实用户 session id。
- [ ] 当目标 around-window 短于 viewport 且存在较新消息时，显式或自动 newer-content 路径无需 scrollbar 即会请求并延伸；每次请求均记录 session fixture、offset、limit、返回边界和 cap，延伸至足够可读内容填满 pane 或实际 conversation tail，且不能退化为 unbounded/full-transcript read。
- [ ] 在每次 newer extension 前后测量所选 input row 相对 pane 顶部的 viewport offset，最大漂移不超过 2 CSS px；work segment 在全过程保持 collapsed，测试断言其折叠状态和 DOM 结构未展开，不能通过展开 segment 消除空白。
- [ ] 正控证明短 held window 且有 newer page 时至少发出一条符合 offset/limit/cap 的 newer request 并新增可见 transcript 内容；负控证明已足以填充 viewport 的 held window 不发起多余 newer request。两臂均记录 request ledger 与 row/window 边界。
- [ ] 从 detached jump window 按真实 Scroll to bottom 操作后，断言 reader 到达 fixture 标注的真实 conversation latest anchor，而非只到 held-window bottom；若产品改为 newer extension 语义，则断言该路径有界延伸并最终到达同一 latest anchor，按钮状态与 pane 位置一致。
- [ ] 保留既有 older paging 与 detached-reader ownership：真实向上 paging 仍使用旧页 offset/limit 并将可见 anchor 恢复误差控制在 2 CSS px 内；既有 `mounted-pending-layout` geometry 用例作为独立控制继续通过，并在记录中区分 row geometry 与 around-window 内容读取。
- [ ] 在短-window fixture 上仅打开再关闭 InputOutline overlay，记录前后 request ledger、row count、transcript content height 和 scrollTop；除 overlay 造成的预期 viewport geometry 变化外，overlay 操作不得触发 transcript history read、改变 rows/content height 或移动阅读位置。

## DoD

提交中保留真实 Chromium 路由回归、稳定 fixture、逐请求 bounded pagination ledger、anchor drift 读数和 collapsed-work-segment 断言；earliest/middle/latest jump、Scroll to bottom 到真实 tail、旧页控制及 overlay 无读取控制均可重复运行。实现只扩展短 detached around-window 的 newer-content 路径，不把 row geometry 或 first-open settle 当作加载机制，并记录每次请求 offset/limit 与累计 cap。

## Touches

- src/modules/chat-session/hooks/chatSessionJumpController.ts
- src/modules/chat-session/hooks/chatSessionScrollController.ts
- src/modules/chat-session/hooks/chatSessionWindowController.ts
- src/modules/chat-support/outline/InputOutlineDrawer.tsx
- src/modules/chat/ChatInterface.tsx
- src/modules/chat-session/tests/chatSessionController.test.ts
- src/modules/chat-session/tests/sessionStore.test.ts
- src/modules/chat/tests/transcriptScrollOwnership.test.tsx
- e2e/transcript-follow.spec.ts
- docs/architecture/04-message-store-and-lazy-loading.md
- tasks/gap-input-outline-short-window-newer-extension.md