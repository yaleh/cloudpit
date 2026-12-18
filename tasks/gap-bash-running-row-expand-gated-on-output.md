---
id: gap-bash-running-row-expand-gated-on-output
title: 运行中的 Bash 命令行不可展开：展开能力与「有输出」解耦（P0）+ 空输出边界态（P1）
status: ready
labels:
  - gap
  - defect
  - ui
parent: null
children: []
extra:
  schema: execution
---
## Proposal

### 现状与根因
`src/modules/chat/tools/BashCommandDisplay.tsx` 把「能否展开」与「有没有输出」绑成同一个条件 `hasOutput`（:56）：

- `toggle()` 只在 `hasOutput` 时切换（:83-87）；
- header 的 `role` / `tabIndex` / `aria-expanded` 只看 `hasOutput`（:109-111），运行中的行不可点、不可聚焦；
- chevron 在 `!hasOutput` 时 `opacity-0`（:128），视觉上也不可发现；
- 命令 span 关闭态是 `truncate` 且没有 `title`（:137-144），长命令只剩省略号；
- 输出体只在 `open && hasOutput` 时渲染（:187）。

运行中的 Bash 还没有 `tool_result`（`ToolRenderer.tsx:153-155` 的 output 只来自 toolResult），所以 `hasOutput=false` ⇒ 整行不可展开。Claude 的 stream-json 在命令结束前不提供 stdout；Codex 在 `in_progress` 时已发 partial output（`server/modules/providers/list/codex/sessions/codex-sessions.provider.ts:2125-2140`），因此 Codex 的运行中行本来就可展开——修复必须保护这条路径。

复现（MCP 浏览器，会话 f0354ec5）：最后一个 WorkSegment 可展开，内部已完成命令可展开看输出；仍在执行的那条卡片没有 `role=button` / `aria-expanded`，chevron `opacity-0`，命令被 `truncate`，且没有 `<pre>`。

### P0：解耦展开能力与输出
1. 引入 `const canExpand = open || hasOutput || isRunning;`（`open` 保证已展开的行始终可关闭）。
2. `role` / `tabIndex` / `aria-expanded` / Enter/Space / `cursor-pointer` 全部改用 `canExpand`；chevron 仅在 `!canExpand` 时 `opacity-0`。
3. 命令 span 增加 `title={command}`，桌面端悬停即可读全命令。
4. running spinner 增加 `role="status" aria-label="Running"`。
5. `open` 时 header 现有 `whitespace-pre-wrap break-all`（:140）会把完整命令折行显示，不需要在 body 重复命令。

### P1：空输出边界态
`open && !hasOutput && !isExporting` 时渲染一行状态体：

- `isRunning` ⇒ `data-bash-output-state="waiting"`（文案 `chat:misc.waitingForOutput`，说明命令结束后显示输出）；
- 已结束且仍无输出 ⇒ `data-bash-output-state="empty"`（`chat:misc.noOutput`，「无输出」）。

已结束且空输出的行只有在用户运行中主动展开过时才会出现该状态体；关闭后 `canExpand` 变 false，不会给所有空输出命令都加 chevron。导出（`TranscriptRenderContext.isExporting=true`）不渲染该状态体，避免静态文档出现「等待输出」；有输出时仍照旧导出 `<pre>`。

新增 i18n key 至少写入 `src/modules/i18n/locales/en/chat.json` 与 `src/modules/i18n/locales/zh-CN/chat.json`（其余语言按现有 fallback 走英文）。

### 不做
- 不在 Claude 上实现运行中 stdout 流（协议不提供；需要后台任务或 provider 改造，另立任务）。
- 不改 `WorkSegmentRecord`（外层工作段已可展开）与 AC-194 的 taskState 路径。

<!-- dedup-ref -->
相关但不同机制（均已 done）：`gap-work-segment-recent-activity-header`（工作段头部的 running 指示）与 `gap-transcript-closed-surface-unmount-invariant`（折叠面卸载不变量，本任务只更新其 Bash 条目的证据）。当前无 open 任务 Touches 这些文件（granularity-advice peers=[]）。

## AC

- [ ] AC1 P0 渲染判据：新增 `src/modules/chat/tests/bashRunningRow.test.tsx`，运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx` 退出 0。用例至少读数：
  (a) `status="running"` 且无 toolResult：header `role=button`、`tabindex=0`、`aria-expanded=false`；命令 span 的 `title` 等于完整命令；chevron 不含 `opacity-0`；点击后 `aria-expanded=true`、命令 span class 含 `whitespace-pre-wrap`、出现 `[data-bash-output-state="waiting"]`、无 `<pre>`；
  (b) `status="running"` 且有 partial 输出：点击后 `<pre>` 含该输出（Codex 臂）；
  (c) `status="completed"` 且无输出、从未展开：无 `role=button`（负臂，不允许凭空多出空展开面）。
- [ ] AC2 P1 边界态：同一测试文件内，运行中展开后 rerender 为已完成且无输出：body 变 `[data-bash-output-state="empty"]` 且无 `<pre>`；再点击关闭后 body 消失，header 不再可展开。
- [ ] AC3 导出臂：同一测试文件用 `TranscriptRenderContext.Provider value={{isExporting:true}}` 渲染：运行中无输出的行不出现任何 `[data-bash-output-state]`；有输出的行仍渲染 `<pre>`。
- [ ] AC4 折叠面不变量：更新 `src/modules/chat/transcript/closedSurfaceInventory.ts` 的 BashCommandDisplay 条目——`unmountEvidence` 同时保留输出体分支并新增状态体分支，`closedHeader` 文案覆盖状态体；运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx` 退出 0（Bash 面仍 0→1→0）。
- [ ] AC5 回归与静态检查：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx src/modules/chat/tests/toolInterruptedRow.test.tsx src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx` 退出 0；`npm run typecheck` 退出 0；`npm run lint` 退出 0。

## DoD

- 在真实浏览器（隔离实例或 dev server）造一条仍在运行的 Bash 调用：展开该工作段后，运行中的命令行可点击展开，header 折行显示完整命令，并出现 waiting 状态；命令结束后若空输出出现 empty 状态，有输出则出现 `<pre>` 输出。附命令全文、DOM 读数或截图作为 Evidence。
- 已完成/有输出/导出/Codex partial-output 的既有行为不回退；关闭态不残留 body 文本。
- Touches 与最终 diff 一致；AC 全部有真实读数而非「测试存在」。

## Touches

- src/modules/chat/tools/BashCommandDisplay.tsx
- src/modules/chat/transcript/closedSurfaceInventory.ts
- src/modules/chat/tests/bashRunningRow.test.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- tasks/gap-bash-running-row-expand-gated-on-output.md