---
id: gap-transcript-closed-surface-unmount-invariant
title: 固化 transcript 全部关闭态折叠面的内容卸载不变式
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

`gap-chat-closed-collapsible-body-readable-text` 已让共享 `CollapsibleContent` 在关闭时卸载 children，并验证了消息工具内容与 QuayPanel 消费面。仍需把规则提升为 transcript 的可检查不变式：逐类盘点 transcript 中关闭态 disclosure/collapsible 的实现，识别绕过共享原语、使用 CSS 零高度但继续挂载文本的路径，并为每类保留关闭、打开、再关闭的产品组件契约。此任务不重复修已完成的共享原语根因，而是审计其余关闭面并防止回归。

## AC

- [ ] `src/modules/chat/transcript` 与聊天 transcript 组件的 disclosure 清单有逐项实现映射；每个关闭态文本承载面均指向卸载/不渲染逻辑或明确证明不承载文本。静态检索/清单测试能检测新增未登记的关闭面。
- [ ] 产品组件测试逐项断言关闭态 body 不在 `textContent` 中、打开后内容出现、再次关闭后内容消失；运行 `bash scripts/with-memory-cap.sh npx vitest run <精确新增/更新测试文件>` 退出 0。
- [ ] 真实页面交互覆盖盘点中所有有用户可达路径的折叠面，记录折叠/展开/再折叠的 DOM 文本读数与截图；不能仅凭 `data-state=closed` 或零高度证明卸载。
- [ ] 反假臂：测试一个 `overflow-hidden`、高度为零但 children 仍挂载的替代实现，断言契约失败；另测试一个无文本 body 的非 disclosure 行，断言它不会被误报为失败。

## DoD

落地后 transcript 的每一种关闭态折叠文本面都由实际组件级反例测试保护，且一次真实浏览器遍历证明用户关闭后文本不再存在于 DOM、重新打开可见、再次关闭再次消失。新加折叠实现若不遵循此语义会被清单/测试拦下；截图及读数保存在 `tmp/` 并附在任务证据中，存在适用场景时同时运行场景运行器并保存 JSON 报告和检查点截图。

## Touches

- tasks/gap-transcript-closed-surface-unmount-invariant.md
- src/modules/chat/transcript/WorkSegmentRecord.tsx
- src/modules/chat/transcript/ToolMessage.tsx
- src/shared/ui/Collapsible.tsx
- src/modules/chat/tests/collapsibleClosedBody.test.tsx
- src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx (new)
