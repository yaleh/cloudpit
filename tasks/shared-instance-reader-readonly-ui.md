---
id: shared-instance-reader-readonly-ui
title: MU-08 Reader 只读 UI：浏览/历史 transcript/实时输出保留，聊天/文件/git/终端/审批写控件禁用或隐藏
status: todo
labels:
  - shared-instance
  - ui
parent: null
children: []
extra:
  milestone: MU-08
depends_on:
  - shared-instance-principal-capability-contract
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-533
---
## Proposal

Reader 的权限必须由服务端 Gate 保证，但 UI 仍要如实表达“只读”，否则 Reader 会不断点击被服务端拒绝的操作、看到误导性的成功态。现有前端没有角色概念：`ChatInterface.tsx` 永远显示输入框、`FileTree.tsx` 永远显示上传/删除/重命名、`GitPanel.tsx` 永远显示提交/分支操作、`Shell.tsx` 接受 PTY 输入、设置页仍有可写 Tab。

本任务给 Reader 一个明确的只读界面：订阅/浏览/历史 transcript/实时输出/必要元数据保持可用；写操作控件隐藏或禁用并带原因；角色信息来自 Principal 而非本地猜测。UI 隐藏只是可理解性，最终拒绝仍由 MU-04/05/06 的服务端 Gate 完成。

## Plan

1. 新增 `src/modules/auth/useSharedInstanceRole.ts`：从 `useAuth()` 暴露的 Principal 读取 role（shared 模式）；单用户模式返回 `null`，所有只读限制不生效。
2. 新增 `ReaderModeBanner.tsx`：在聊天/文件/git/终端区域显示“Reader 只读”及原因，12 语言文案。
3. 聊天：Reader 可查看 transcript/实时输出，输入框与发送/编辑/中断/审批按钮隐藏或禁用；不伪造“发送成功”。
4. 文件与 git：Reader 可浏览树/内容/历史/diff；上传、删除、重命名、提交、分支、worktree 控件隐藏或禁用；服务端 403 时显示可读错误而不是崩溃。
5. 终端：Reader 可看实时输出（若已有只读订阅面），输入/重启/快捷键发送禁用。
6. 设置：Reader 可见只读设置与账号信息；写设置 Tab 显示无权限；不改变 Owner/Writer 的界面。
7. 测试 `sharedInstanceReaderUi.test.tsx`：三角色渲染断言；Reader 的每个写控件不可用且不会发出写请求；只读内容仍可见；单用户模式无 banner/限制；12 locale 键完整。

## AC

- [ ] AC1：`npx vitest run src/modules/auth/tests/sharedInstanceReaderUi.test.tsx` 退出 0；覆盖 Reader/Writer/Owner 三角色渲染：Reader 的聊天发送、文件写、git 写、终端输入、审批按钮均不可用；Writer/Owner 对应控件可用。
- [ ] AC2：Reader 仍可浏览项目/会话/历史 transcript/实时输出/必要元数据；测试断言这些只读面真实渲染。
- [ ] AC3：UI 禁用不冒充安全：测试同时断言 Reader 的写请求若被直接发出会收到服务端 403（用 mock API 或真实响应），界面显示无权限。
- [ ] AC4：单用户模式（role=null）不出现 Reader banner，不改变现有控件与测试。
- [ ] AC5：12 个 locale 的 `common.json` 新键齐全；无硬编码英文/原始 key；i18n 检查退出 0。
- [ ] AC6：`npx tsc --noEmit -p tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`。

## DoD

- 真对象：三角色界面由组件测试实际渲染；Reader 的只读体验与写限制可见、可理解。
- 服务端仍是唯一安全边界；UI 只负责表达状态与减少误操作。
- 单用户默认 UI 无回归；12 语言完整。

## Touches

- tasks/shared-instance-reader-readonly-ui.md
- src/modules/auth/useSharedInstanceRole.ts (new)
- src/modules/auth/ReaderModeBanner.tsx (new)
- src/modules/auth/tests/sharedInstanceReaderUi.test.tsx (new)
- src/modules/chat/ChatInterface.tsx
- src/modules/file-tree/FileTree.tsx
- src/modules/file-tree/FileContextMenu.tsx
- src/modules/git-panel/GitPanel.tsx
- src/modules/shell/Shell.tsx
- src/modules/shell/TerminalShortcutsPanel.tsx
- src/modules/i18n/locales/de/common.json
- src/modules/i18n/locales/en/common.json
- src/modules/i18n/locales/es/common.json
- src/modules/i18n/locales/fr/common.json
- src/modules/i18n/locales/id/common.json
- src/modules/i18n/locales/it/common.json
- src/modules/i18n/locales/ja/common.json
- src/modules/i18n/locales/ko/common.json
- src/modules/i18n/locales/ru/common.json
- src/modules/i18n/locales/tr/common.json
- src/modules/i18n/locales/zh-CN/common.json
- src/modules/i18n/locales/zh-TW/common.json
