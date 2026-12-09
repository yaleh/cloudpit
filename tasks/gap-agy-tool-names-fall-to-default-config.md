---
id: gap-agy-tool-names-fall-to-default-config
title: 为 agy run_command 提供专用工具摘要，避免默认渲染原始参数 JSON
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

agy ACP 的 `run_command` 输入使用 `CommandLine`、`WaitMsBeforeAsync`、`toolSummary` 字段，而 `TOOL_CONFIGS` 当前没有对应条目，调用因此落入 Default，把完整参数对象作为可折叠 JSON 内容。既有 `gap-chat-closed-collapsible-body-readable-text` 已修复关闭态内容残留在 DOM 的问题；本任务单独补齐 agy 工具名的产品级呈现，使命令行在主行可读，其他参数仅在用户主动展开时查看，不再把不透明原始 JSON 当成默认摘要。

## AC

- [ ] `run_command` 对象输入按 `CommandLine` 显示单行命令摘要，空值或非对象输入有稳定回退；测试断言实际 `TOOL_CONFIGS` 选择结果不是 Default 的整段 JSON。
- [ ] `WaitMsBeforeAsync` 与 `toolSummary` 不进入主摘要；若保留细节入口，展开后可读到字段名和值，默认关闭时 `textContent` 不含这些字段。运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat-tool-configs/tests/<新增或既有精确测试文件>` 退出 0。
- [ ] 以真实 `run_command` transcript 行检查渲染结果：主行含命令、无原始参数块；手动展开后细节符合上项。记录浏览器读数和截图，不以静态配置存在作为验收。

## DoD

在真实运行的聊天页面中操作一条 agy `run_command`：折叠时用户可辨认命令但看不到完整 opaque JSON，展开后需要的执行元数据仍可检查；页面刷新后呈现一致。相应配置与针对回退机制的组件/配置测试真实覆盖此调用路径，并满足仓库 UI 验证要求（MCP 浏览器操作截图；若有可用场景，同时提供场景报告）。

## Touches

- tasks/gap-agy-tool-names-fall-to-default-config.md
- src/modules/chat-tool-configs/configs/toolConfigs.ts
- src/modules/chat-tool-configs/tests/toolConfigs.test.ts (new; if an existing focused test is discovered, update this entry before execution)
- src/modules/chat/tests/collapsibleClosedBody.test.tsx
