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

- [x] AC1 P0 渲染判据：新增 `src/modules/chat/tests/bashRunningRow.test.tsx`，运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx` 退出 0。用例至少读数：
  (a) `status="running"` 且无 toolResult：header `role=button`、`tabindex=0`、`aria-expanded=false`；命令 span 的 `title` 等于完整命令；chevron 不含 `opacity-0`；点击后 `aria-expanded=true`、命令 span class 含 `whitespace-pre-wrap`、出现 `[data-bash-output-state="waiting"]`、无 `<pre>`；
  (b) `status="running"` 且有 partial 输出：点击后 `<pre>` 含该输出（Codex 臂）；
  (c) `status="completed"` 且无输出、从未展开：无 `role=button`（负臂，不允许凭空多出空展开面）。
- [x] AC2 P1 边界态：同一测试文件内，运行中展开后 rerender 为已完成且无输出：body 变 `[data-bash-output-state="empty"]` 且无 `<pre>`；再点击关闭后 body 消失，header 不再可展开。
- [x] AC3 导出臂：同一测试文件用 `TranscriptRenderContext.Provider value={{isExporting:true}}` 渲染：运行中无输出的行不出现任何 `[data-bash-output-state]`；有输出的行仍渲染 `<pre>`。
- [x] AC4 折叠面不变量：更新 `src/modules/chat/transcript/closedSurfaceInventory.ts` 的 BashCommandDisplay 条目——`unmountEvidence` 同时保留输出体分支并新增状态体分支，`closedHeader` 文案覆盖状态体；运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx` 退出 0（Bash 面仍 0→1→0）。
- [x] AC5 回归与静态检查：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx src/modules/chat/tests/toolInterruptedRow.test.tsx src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx` 退出 0；`npm run typecheck` 退出 0；`npm run lint` 退出 0。

## DoD

- 在真实浏览器（隔离实例或 dev server）造一条仍在运行的 Bash 调用：展开该工作段后，运行中的命令行可点击展开，header 折行显示完整命令，并出现 waiting 状态；命令结束后若空输出出现 empty 状态，有输出则出现 `<pre>` 输出。附命令全文、DOM 读数或截图作为 Evidence。
- 已完成/有输出/导出/Codex partial-output 的既有行为不回退；关闭态不残留 body 文本。
- Touches 与最终 diff 一致；AC 全部有真实读数而非「测试存在」。

## Evidence

实现提交：`99de0ee4d feat(chat): expand a running Bash row independently of output`（worktree `gap-bash-running-row-expand-gated-on-output`，merge-target develop = dc7f2e0e3）。

### 单元读数（AC1–AC5）
- AC1/AC2/AC3 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/bashRunningRow.test.tsx` → `Test Files 1 passed (1) / Tests 5 passed (5)`。5 个用例分别覆盖：(a) running 无结果 —— role=button / tabindex=0 / aria-expanded=false / span title 等于完整命令 / chevron 不含 opacity-0 / 无 pre；点击后 aria-expanded=true、class 含 whitespace-pre-wrap、waiting=1、pre=0；(b) running + partial 输出 —— pre 含 `vite v6 ready in 1200 ms`；(c) completed 无输出未展开 —— 无 role=button、无状态体、chevron 含 opacity-0；(d) waiting → rerender completed 无输出 → empty=1 且 pre=0，关闭后状态体消失且 header 不再可展开；(e) isExporting=true —— running 无输出无任何 `[data-bash-output-state]`，有输出仍渲染 pre 且含 `hi`。
- AC4 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/transcript/tests/closedSurfaceUnmountInvariant.test.tsx` → `22 passed (22)`；inventory entry 现为 `unmountEvidence: ['{open && hasOutput && (', '{open && !hasOutput && !isExporting && (']`，closedHeader 说明输出体与 waiting/empty 状态体均 open-only；Bash 面仍走 closed → present → closed。
- AC5 四文件共同运行 → `4 passed / 40 tests`；`npm run typecheck` exit 0（三个 tsconfig 均通过）；`npm run lint` exit 0，`: error ` 计数 0（仅有 develop 既有 importx warning）。

### 真实浏览器读数（DoD）
临时 scratch Playwright spec（`e2e/zz-bash-running-row-probe.spec.ts` + 临时 playwright.config 注册，采集后删除/还原，不入分支）在 harness 自起的真实 `server/index.ts` + 真实 Vite client（worktree 源码）上运行 debug-agent 场景：第一个 Bash `echo quick-arm` 完成，第二个 Bash 以完整长命令
`sleep 15 --one --two --three --four --five --six --seven --eight --nine --ten`
启动并用 `await-release` 把 walk 停在结果之前（真实 run 在飞、无 tool_result）。
- 展开前：`segments=1 cards=0`；点击工作段展开后读内部运行中的卡片：
  `dod.running={"foldedStatus":"running","role":"button","tabindex":"0","ariaExpanded":"false","title":"sleep 15 --one --two --three --four --five --six --seven --eight --nine --ten","commandClass":"... truncate","chevronClass":"... transition-transform duration-200","waiting":0,"empty":0,"pre":0}`
  （chevron class 不含 opacity-0；title 为命令全文）
- 点击 header 后：
  `dod.opened={"foldedStatus":"running","role":"button","tabindex":"0","ariaExpanded":"true","title":"...","commandClass":"... whitespace-pre-wrap break-all","chevronClass":"... rotate-90","waiting":1,"empty":0,"pre":0}`
- POST /api/debug-agent/release 后（结果是仅含 `\n` 的 tool_result，trim 后无输出）：
  `dod.empty={"foldedStatus":"completed","role":"button","tabindex":"0","ariaExpanded":"true","commandClass":"... whitespace-pre-wrap break-all","waiting":0,"empty":1,"pre":0}`
- 第二会话（有输出、结果先于页面打开落盘）：`dod.outputPre="output-arm says hi"`，`<pre>` 正常渲染。
- 截图：`/tmp/dod-bash-running-row-running.png`（running+waiting）、`/tmp/dod-bash-running-row-empty.png`（empty）、`/tmp/dod-bash-running-row-output.png`（pre）。
- 反证臂（同一 spec 对 `develop` 版 BashCommandDisplay 运行）：`dod.running={"foldedStatus":"running","role":null,"tabindex":null,"ariaExpanded":null,"title":null,"commandClass":null,"chevronClass":"... opacity-0","pre":0}`，断言 `Expected: "button" Received: null` 变红 —— 探针能红，不是恒绿。

### 续轮：suite 红修复（locale key-set pin 重测）
上一轮 fan-in 全量 suite 红在 `src/modules/chat/tests/inlineQuoteChip.test.tsx`（`en key set unchanged`）。该文件用 sha256 钉住 en / zh-CN 两个 locale 的完整 key 路径集合；本任务的 P1 状态体确实新增了 `misc.noOutput` / `misc.waitingForOutput`（en 既有 `misc` 块 + zh-CN 新建顶层 `misc` 块），故这是任务引入的真实红，不是环境噪声（duplicate-key、completeness 等其它 locale 测试均绿）。
- 先在 worktree 复现红：`EN actual=81fb30070b89fa4ca63ee1d0221c3f59ff5f82a8aa42e8a10ce775a8a4505762` vs pinned `9130a9f2...`。
- 合并最新 develop（`git merge develop`，ort 策略，无冲突）后重测两个 digest 并更新 pin（附重测注释）：
  - `EN_KEY_SET_DIGEST = 81fb30070b89fa4ca63ee1d0221c3f59ff5f82a8aa42e8a10ce775a8a4505762`
  - `ZH_KEY_SET_DIGEST = c37aa66fad6aefba561b1bd8b68236aeec6cc41f20cc33328b6fa8c3b0054496`
- `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/inlineQuoteChip.test.tsx` → 5 passed（见本轮读回）。

### 环境读数
- `registry-bare-filename-scan --check --root <worktree>` exit 1，输出 `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`。这是该扫描器在 claudecodeui（非 quay-shaped tree，plugin/scripts 无 quay carrier）上的既有 canary 失败，develop 原样复现，与本次 diff 无关；按既有证据记录为 not-applicable，不新增 carrier。
- `anti-drift-touches-check --merge-target develop` → `ANTI-DRIFT OK ... 5 actual file(s), all within declared Touches (6 glob(s))`（重测 pin 后为 6 actual file(s)，Touches 增加 `src/modules/chat/tests/inlineQuoteChip.test.tsx`）。
- 导出/关闭态不回归由 AC3 与 AC2 的 DOM 读数覆盖；关闭态 body 卸载由 AC4 的 0→1→0 覆盖。

该轴仍暗,理由:本任务只改 Bash 命令行的展开判据与空输出状态体渲染，未移动模块边界或依赖边，L_D/L_G 无读数变化。

## Touches

- src/modules/chat/tools/BashCommandDisplay.tsx
- src/modules/chat/transcript/closedSurfaceInventory.ts
- src/modules/chat/tests/bashRunningRow.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- tasks/gap-bash-running-row-expand-gated-on-output.md

## Blocker

**2026-12-18T02:59:00.140Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/inlineQuoteChip.test.tsx: AssertionError [ERR_ASSERTION]: en key set unchanged [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：dd04c521-2e12-4012-afb7-4c794f9b61c6
- 续轮已修复：重测 locale key-set pin（见 Evidence「续轮：suite 红修复」），Touches 已补 `src/modules/chat/tests/inlineQuoteChip.test.tsx`。
