---
id: gap-chat-closed-collapsible-body-readable-text
title: 折叠的 Collapsible 把 body 留在 DOM 里（高 0 但 textContent/innerText
  可读）：`run_command` 因 TOOL_CONFIGS 无条目落到 Default 的整段 JSON，于是「正文后紧跟参数
  JSON」可被复制/读屏/快照读到，刷新后（已并进折叠 segment）消失
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Finding

**症状（用户侧）。** 本会话在 live 视图里，最后一段正文、`MD` 复制控件之后，紧跟着一坨原始参数 `{ "CommandLine": …, "WaitMsBeforeAsync": 10000, "toolSummary": … }` 和随后的 `Command exited with code 0. / Command output:`；刷新页面后这坨文本消失。用户据此认为 live 视图把工具参数画进了正文。

**读数一：它不是画出来的，但它确实在文本里（vitest，产品组件）。** 一次性探针 `tmp/scratch-tests/probe-closed-body.test.tsx`（`bash scripts/with-memory-cap.sh npx vitest run …` → 2 passed；读完已从 `src/` 移出，不留在测试目录里）直接渲染一个 `run_command` 行（`toolInput` 为那坨 JSON 字符串、`toolStatus: 'completed'`）：

- 单行状态：`container.textContent` = `"Antigravityrun_command/CommandLine, WaitMsBeforeAsync, toolSummary{\n  \"CommandLine\": \"cd /data/home/yale/work/claudecodeui …\"…}"` ⇒ `STANDALONE_HAS_JSON=true`。
- 同一行放进 `<WorkSegmentRecord expanded={false}>`：`textContent` = `"run_command/run_command10ms"` ⇒ `SEGMENT_HAS_JSON=false`。

**读数二：真实页面上的几何（Playwright，`tmp/pw-json-chain.mjs` / `tmp/pw-closed-body.mjs`）。** 携带 `"CommandLine"` 的 `<pre>` 实测高 114 px、宽 804 px，但它的祖父是 `DIV.overflow-hidden` 高 **0**、`DIV.grid.transition-[grid-template-rows]` 的 `data-state="closed"` 且计算值 `grid-template-rows: 0px`、高 **0**。也就是说：**一行像素也没画，但节点挂在 DOM 里。**

**机制（实读源码）。**

1. `src/shared/ui/Collapsible.tsx:82-102`：`CollapsibleContent` 无论开合都渲染 `{children}`，只是把外层切到 `grid-rows-[0fr]` + 内层 `overflow-hidden`。关闭 = 高度 0，**不是不挂载**。
2. `src/modules/chat-tool-configs/configs/toolConfigs.ts` 的 `Default` 条目：`getContentProps` 把整个 `input` `JSON.stringify(input, null, 2)` 送给 `TextContent` 的 `format: 'code'`，`defaultOpen: false`。agy 的工具名（`run_command`、`read_file` …）在 `TOOL_CONFIGS` 里**一个条目也没有**（表里是 `Bash`/`PowerShell`/`WebSearch`/`Edit`…），于是每次 shell 调用都落到这条分支，而那坨 JSON 就是它的 body。
3. `src/modules/chat/transcript/WorkSegmentRecord.tsx:30-40` 的注释与实现：折叠的 **segment** 根本不调 `renderMember`（实测 `SEGMENT_HAS_JSON=false`）。于是同一个工具行，在「单独一行」时把参数 JSON 挂在 DOM 里（高 0），一旦被 `groupWorkSegments` 吸进一段 work segment 就彻底不在 DOM 里了。

**为什么用户会看到它（这条是把「DOM 事实」连到「人看见」的那一步，尚未坐实）。** 三种可达路径都是同一个机制：① 折叠体的 `textContent` 进了「复制整条消息 / 全选」的内容（`MD` 控件正坐在它旁边，用户描述的顺序是先正文、再 `MD`、再 JSON）；② 读屏器/无障碍树遍历可见性不看 CSS 高度，`overflow-hidden` + 0 高不会把它从前一棵树里拿掉；③ 自动化/快照类工具（页面快照、`innerText`/`textContent` 抽取）同样会抽到它。反面状态已经实测：刷新后那一段落进折叠的 work segment ⇒ text 里根本没有字样。这正是「刷新后就消失」的那条不对称。

**已排除的假设。** ① 不是 `stream_delta` 把 JSON 当正文送下来：live 归一化只在 `sessionUpdate: 'tool_call'` 时把 `update.rawInput ?? update.args` 放到 `toolInput`（`server/modules/providers/list/agy/acp/agy-acp-normalize.ts:150-163`），文本帧不带它。② 不是正文渲染分支把 JSON 当 JSON 画：《MessageComponent》的「纯 JSON 内容」分支只对 `formattedMessageContent` 生效，而该行是 `isToolUse`，走的是 `displayText` + `ToolRenderer`。③ 不是今天的回归：`git log --since=2026-12-09T05:30:00Z` 扫过 chat 模块，`toolConfigs.ts`、`Collapsible.tsx`、`TextContent.tsx` 最后一次改动均在 9-01/10-31。

**修法（选最小可验收的一条）。** 让「关闭」等于「不在文本里」：`CollapsibleContent` 在关闭时把 children 从树上拿掉（或改为 `hidden` + 不渲染，或 `content-visibility` 之外再加 `visibility: hidden` 不够——那条仍然在 `textContent` 里，必须是不挂载）。这一条同时把折叠体的动画契约保持住：开合仍是同一次渲染的两态，不新增状态，不引入 `useEffect` 延迟挂载；`defaultOpen` 与「导出时强制展开」（`useIsExportingTranscript`）两条现有语义不变。

作为第二条（可拆）：给 `TOOL_CONFIGS` 加 agy 名字的条目（`run_command` → `Bash` 那样的单行命令行），让 shell 调用永远不走 `Default` 的整段 JSON。本条只做前一条，因为它是「刚刷新后也能验」的那一半；后者是「让代理工具读起来像工具」的体验问题。

<!-- dedup-ref --> 机制去重（立案时实测）：`grep -lF "grid-rows-[0fr]" tasks/*.md`、`grep -lF "Collapsible.tsx" tasks/*.md`、`grep -lF "workSegments.ts" tasks/*.md` 的在飞（todo/ready）命中均为 **0**（命中的 `gap-work-segment-*` 全为 done，且分别量的是标题/展开集/锚点，不是「关闭时节点仍挂载」）。与本次刚落地的 `gap-agy-acp-ceiling-bounds-wall-clock-not-progress` 不重叠：那条在 `server/` 的 ACP 计时，本条在 `src/` 的折叠体挂载。separate。

## AC

- [x] AC1 红态基线（新判据 `src/modules/chat/tests/collapsibleClosedBody.test.tsx`）：渲染 `<Collapsible defaultOpen={false}><CollapsibleContent><pre>{"CommandLine":"x"}</pre></CollapsibleContent></Collapsible>`，断言 `container.textContent` **不含** `"CommandLine"`；改动前该臂红（把实测的 `STANDALONE_HAS_JSON=true` 与 `textContent` 原文贴进 Evidence）。`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/collapsibleClosedBody.test.tsx` 退出 0。
- [x] AC2 开态对照：同一棵树 `defaultOpen` 或点击 trigger 后 `container.textContent` **含** `"CommandLine"` 且 `<pre>` 可见（`getBoundingClientRect().height > 0`），证明修法不是「永久不渲染」。
- [x] AC3 真实产品路径：把一次性探针 `tmp/scratch-tests/probe-closed-body.test.tsx` 的两条臂（单行 `run_command` / 折叠 segment）并入新判据 `collapsibleClosedBody.test.tsx`：`STANDALONE_HAS_JSON=false` 与 `SEGMENT_HAS_JSON=false`（改动前是 `true` / `false`，这个差就是本条的**那条红**）；同一行的**开态**再给一次 `true`。
- [x] AC4 既有契约不红：`npx vitest run src/modules/chat/tests/workSegmentCollapsedTitle.test.tsx src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx src/modules/chat/tests/transcriptExportWorkSegments.test.tsx src/modules/chat/tests/reasoningCollapsedSpacing.test.tsx` 退出 0（折叠标题、展开持久、导出强制展开、Reasoning 折叠间距）。
- [x] AC5 MCP 浏览器实际操作 + 截图：在本会话页面（`http://127.0.0.1:3001/session/9a95611a-…`）对一个 `run_command` 行取 `textContent` 读数，截两张图存 `tmp/bug-repro-closed-body.png`（关闭：文字里无 `"CommandLine"`）与 `tmp/bug-repro-open-body.png`（展开：有）；两张图与两份读数（JSON）贴进 Evidence。
- [x] AC6 静态门：`npm run typecheck` 退出 0；`npx oxlint --config .oxlintrc.json src/shared/ui/Collapsible.tsx` 0 告警；`npx vitest run src/modules/chat/tests/` 下与折叠/段落相关的既有文件仍绿（不跑全量套，单文件逐个跑）。

## DoD

真落地判据：在**真实运行页面**上把同一条 `run_command` 行先折叠后展开，用页面内的 `textContent` 读出两个字符串：折叠态**零个** `"CommandLine"`、展开态**至少一个**，两份读数（含 `pre` 的 `getBoundingClientRect().height` 与 `data-state`）与两张截图一同贴进 Evidence；再把同一探针在「刷新后」重跑一次，两个读数不变（证明修法与 live/history 两条路径无关）。`git diff` 只含 `src/shared/ui/Collapsible.tsx`、新判据文件、本任务文件（若为了保住动画而同时改 `CollapsibleDisplay.tsx`，它进 Touches 已列）。

## Evidence

- **AC1 red-first（改动前同一条判据）**: `npx vitest run src/modules/chat/tests/collapsibleClosedBody.test.tsx` → 折叠臂红，失败原文 `closed textContent="toggle{\"CommandLine\":\"x\"}"`（`expect(false)` 收到 `true`）。修复后同文件经 `bash scripts/with-memory-cap.sh npx vitest run …` → `7 passed (7)`，退出 0（含合并进来的两条产品路径臂）。
- **AC2 开态对照**: 同文件 `(open by default)` 与 `(closed, then opened by its trigger)` 两条臂通过：开态 `container.textContent` 含 `"CommandLine"`，`<pre>` 挂在 `[data-state="open"]` 子树下；再点一次 trigger 关回后文字与 `<pre>` 同时消失。jsdom 无布局引擎，`getBoundingClientRect().height > 0` 在真实页面读到 **322 px**（见下）。
- **AC3 真实产品路径**: 一次性探针 `tmp/scratch-tests/probe-closed-body.test.tsx`（已从 `src/` 移出，不入 git）的两条臂并入 `collapsibleClosedBody.test.tsx`，同文件 `7 passed (7)`：单行折叠 `STANDALONE_HAS_JSON=false`（改动前探针实测 `true`，这个差就是本条的红）、点自身 trigger 后 `true`；折叠 segment `SEGMENT_HAS_JSON=false`（改动前亦为 `false`，segment 折叠本就不挂载成员）；展开 segment 后该行仍折叠（false），点开后 `true`。
- **AC4 既有契约**: 四个指定文件 `4 passed (4 files)` / `12 passed (12)`（折叠标题、展开持久、导出强制展开、Reasoning 折叠间距）。另跑 collapse/segment/transcript 同族 11 个文件 → `11 passed (11)` / `82 passed (82)`。
- **AC5 真实页面 + 截图**: `transport: playwright-node-real-chromium; mcp_browser_tools: unavailable`（本 worker 无 MCP 浏览器工具，按仓库既有 no-MCP-browser 路径用 Chromium 直接驱动真实页面）。页面是任务 worktree 的 Vite dev server `http://127.0.0.1:5199/session/9a95611a-4de8-4c1f-98d3-95e02d8d0b4b`，`/api` 代理到运行中的 `:3001`，即**页面代码为含本修复的 worktree、数据为线上真实会话**（`:3001` 自身仍跑旧构建，无法用于验证修复）。目标行 `data-message-timestamp=2026-12-09T09:28:52.255Z`（`run_command`，位于展开的 work segment 内）：
  - 折叠：`textContent` 中 `"CommandLine"` 出现 **0** 次，`<pre>` 未挂载，行高 62 px，trigger `aria-expanded=false`；截图 `tmp/bug-repro-closed-body.png`。
  - 展开（点该行自己的 trigger）：出现 **1** 次，`<pre>` 挂载且 `getBoundingClientRect().height=322` px，行高 390 px，trigger `aria-expanded=true`；截图 `tmp/bug-repro-open-body.png`。
  - 原始读数逐字段见 `tmp/bug-repro-readings.json`。
- **DoD 刷新后重跑**: `page.reload()` 后按同一个 `data-message-timestamp` 重新定位同一行，两个读数逐字段不变：折叠 0 / 展开 1、`pre` 高 322 px、`aria-expanded` false→true；`refreshScrollSteps=0`（同一行仍在挂载窗口内）。
- **AC6 静态门**: `npm run typecheck` 退出 0；`npx oxlint --config .oxlintrc.json src/shared/ui/Collapsible.tsx` 退出 0、0 告警（顺带把该文件内无任何模块引用的 `useCollapsible` 从导出收回为模块私有，消掉该文件原本的 only-export-components 告警，无行为变更）；两个新增测试文件 oxlint 退出 0。
- **变更面**: `git diff` = `src/shared/ui/Collapsible.tsx` + 新判据文件 `src/modules/chat/tests/collapsibleClosedBody.test.tsx` + 本任务文件；未改 `CollapsibleDisplay.tsx`、`TOOL_CONFIGS`、`WorkSegmentRecord`。
- **探针**: `tmp/probe-closed-body.mjs` / `tmp/probe-inspect.mjs`、两份读数与两张截图都在 `tmp/`（gitignored，不进 git）。探索期 `tmp/pw-selectall.mjs` 的 `hasToolSummary:false` 是探针设计缺陷（目标行不在挂载窗口内），不作为反证引用。

- **共享原语的两个既有消费面回归**: 全量扫到 `src/modules/quay/tests/QuayPanel.test.tsx` 的移动端折叠契约原先断言「关闭时卡片 body 仍挂载、展开后是同一个节点」——那正是本任务要移除的旧语义，故按新不变式更新该臂：折叠态 `queryByTestId('quay-panel-task-ledger') === null`、展开时挂载、再折叠再展开内容一致；QuayPanel 40 tests 全绿。同时跑 quay/settings/ui-scenario/project-workspace 消费面 53 files / 365 tests 全绿。此文件因此进入 Touches。

## ADR-007 暗轴

该轴仍暗,理由:本任务只改聊天折叠体的关闭态 DOM 挂载，未改模块分层或依赖图

## Touches

- tasks/gap-chat-closed-collapsible-body-readable-text.md (self-touch)
- src/shared/ui/Collapsible.tsx
- src/modules/chat/tools/CollapsibleDisplay.tsx
- src/modules/chat/tests/collapsibleClosedBody.test.tsx (new; 含原先探针的两条产品路径臂)
- src/modules/quay/tests/QuayPanel.test.tsx (既有契约随共享折叠体新语义更新：折叠态不再挂载卡片 body)

## Notes

不在本条里改 `TOOL_CONFIGS` 的 agy 名字映射（那是「工具行读起来像一行命令」的另一个机制，另立）。也不改 work segment 的折叠语义：`WorkSegmentRecord` 折叠时不渲染成员这一条已经是正确的方向，本条把**卡片级**折叠拉到同一个语义上。

读完即删的探针（不进 git）：`tmp/pw-json-chain.mjs`、`tmp/pw-closed-body.mjs`、`tmp/pw-select-check.mjs`。其中一条教训要写进证据：`tmp/pw-selectall.mjs` 那一轮 `hasToolSummary:false` 是**探针设计缺陷**（目标行不在 30 行挂载窗口内），不得当作反证引用。
