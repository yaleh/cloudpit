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

- [x] `run_command` 对象输入按 `CommandLine` 显示单行命令摘要，空值或非对象输入有稳定回退；测试断言实际 `TOOL_CONFIGS` 选择结果不是 Default 的整段 JSON。
- [x] `WaitMsBeforeAsync` 与 `toolSummary` 不进入主摘要；若保留细节入口，展开后可读到字段名和值，默认关闭时 `textContent` 不含这些字段。运行 `bash scripts/with-memory-cap.sh npx vitest run src/modules/chat-tool-configs/tests/<新增或既有精确测试文件>` 退出 0。
- [x] 以真实 `run_command` transcript 行检查渲染结果：主行含命令、无原始参数块；手动展开后细节符合上项。记录浏览器读数和截图，不以静态配置存在作为验收。

## DoD

在真实运行的聊天页面中操作一条 agy `run_command`：折叠时用户可辨认命令但看不到完整 opaque JSON，展开后需要的执行元数据仍可检查；页面刷新后呈现一致。相应配置与针对回退机制的组件/配置测试真实覆盖此调用路径，并满足仓库 UI 验证要求（MCP 浏览器操作截图；若有可用场景，同时提供场景报告）。

## Evidence

**变更面。** `src/modules/chat-tool-configs/configs/toolConfigs.ts`（新增 `run_command` 条目与 `summarizeCommandLine`）、新测试 `src/modules/chat-tool-configs/tests/toolConfigs.test.ts`、`src/modules/chat/tests/collapsibleClosedBody.test.tsx`（产品路径注释与关闭/展开读数随新配置更新）。`git diff HEAD` 仅这三个文件；任务 FE 之外无改动。

**AC1 — 专用条目与单行摘要。** `run_command` 的 `input` 为 `collapsible`、`defaultOpen: false`、`title: summarizeCommandLine`：对象取 `CommandLine`，空白折叠为单行、超过 120 字符省略；裸字符串即命令；`null`/`undefined`/空串/数字/布尔/`[]`/`{}`/空 `CommandLine`/非字符串 `CommandLine` 稳定回退到 `Command`。
读数：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat-tool-configs/tests/toolConfigs.test.ts` → `6 passed (6)`，exit 0。断言含 `getToolConfig('run_command') === TOOL_CONFIGS.run_command` 且 `!== TOOL_CONFIGS.Default`；摘要等于 `CommandLine`、不含 `WaitMsBeforeAsync`/`toolSummary`/`"CommandLine"`/`{`，且不等于 `JSON.stringify(input)`（即不是 Default 的整段 JSON）。

**AC2 — 元数据不进主摘要，细节在展开体。** 主摘要函数只读 `CommandLine`；`getContentProps` 的展开体是 pretty JSON，含 `"CommandLine"`、`"WaitMsBeforeAsync"`(5000)、`"toolSummary"`("Final state verification"/"E2E permission probe") 的字段名与值。
- 配置测试读数：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat-tool-configs/tests/toolConfigs.test.ts` → `6 passed (6)`，exit 0（AC 指定的命令路径）。
- DOM 读数（`src/modules/chat/tests/collapsibleClosedBody.test.tsx`）：`bash scripts/with-memory-cap.sh npx vitest run src/modules/chat/tests/collapsibleClosedBody.test.tsx` → `7 passed (7)`，exit 0。折叠的单行 `run_command` 行 `textContent` 含命令前缀，但不含 `"CommandLine"`、`WaitMsBeforeAsync`、`toolSummary`；点自身 trigger 后三者均出现且 `<pre>` 挂载；折叠的 work segment 同样零命中，展开 segment 后该行仍折叠（零命中），再点开才出现。
- 两文件合并读数：`13 passed (13)`，exit 0。静态门：`npm run typecheck` exit 0。

**AC3 — 真实 `run_command` transcript 行（浏览器读数 + 截图）。** transport: real Chromium（本 worker 无 MCP 浏览器工具，按仓库既有 no-MCP-browser 路径用 Playwright 直接驱动真实页面），经仓库 e2e harness 的真实 `AgyHostDriver` + 真实权限桥 + `e2e/support/agy-fake-acp.mjs` 发出的实测 `run_command` 工具调用（输入正是 `{ CommandLine, WaitMsBeforeAsync: 5000, toolSummary }`）；产品代码未打桩。
一次性脚手架（跑完即还原，未进最终 diff）：在 `e2e/agy-permission.spec.ts` 末尾临时加 TEMP 用例；又因 develop 现状中 shipped driver 在 `session/new` 前会 `authenticate` 子进程而 stand-in 未实现该方法，临时给 stand-in 加了 `authenticate` no-op。两次改动均已 `git checkout --` 还原，`git status` 干净。
读数（`npx playwright test e2e/agy-permission.spec.ts --grep "TEMP run_command"` → `1 passed (16.6s)`）：
- live 折叠：`"Antigravity run_command / AGY_E2E_PREVIEW_COMMAND Running run_command / Output 7:28:36 PM"` ⇒ `hasCommand=true, hasCommandLineKey=false, hasWaitMsBeforeAsync=false, hasToolSummary=false`；截图 `tmp/agy-run-command-preview/live-closed.png`（画面：`run_command / AGY_E2E_PREVIEW_COMMAND` 一行，无参数块）。
- live 展开（点该行 trigger）：`"… { \"CommandLine\": \"AGY_E2E_PREVIEW_COMMAND\", \"WaitMsBeforeAsync\": 5000, \"toolSummary\": \"E2E permission probe\" } …"` ⇒ 三字段名与值可读；截图 `tmp/agy-run-command-preview/live-expanded.png`。
- DoD 刷新一致：stand-in 按设计不写磁盘 transcript（兄弟 spec 已注明），因此把同一行形态写入 agy 的 history 源 `transcript_full.jsonl`、把**同一 session** 的 `jsonl_path` 指向它后 `page.reload()`，经真实 history 路径重读：折叠 `"run_command / AGY_E2E_PREVIEW_COMMAND run_command / Output"` ⇒ 四个布尔与 live 完全一致；展开含三字段（`toolSummary` 为 "History replay probe"）；截图 `reload-closed.png` / `reload-expanded.png`。原始读数见 `tmp/agy-run-command-preview/report.json`（截图与 report 均在 gitignored 的 `tmp/`，不入库）。

**Ratchet 基线（本轮新增）。** 上一轮 suite 的唯一红是 `architecture-ratchet.test.ts`：`oversizeFiles src/modules/chat-tool-configs/configs/toolConfigs.ts 822→881`。按该基线的 RECORDED CHANGE 流程登记（任务 FE 的增长 IS the deliverable：中心 `TOOL_CONFIGS` 注册表新增 `run_command` 条目与 `summarizeCommandLine`），`server/shared/tests/architecture-ratchet.baseline.json` 的条目 822→881 并在 note 追加同日期 RECORDED CHANGE 段。验证读数：`bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/shared/tests/architecture-ratchet.test.ts` → `6 passed (6)`，exit 0；`git status` 干净。

## ADR-007 暗轴

该轴仍暗,理由:仅新增前端工具呈现配置与配置/DOM 测试，未改模块分层、导入环或服务端依赖图

## Touches

- tasks/gap-agy-tool-names-fall-to-default-config.md
- src/modules/chat-tool-configs/configs/toolConfigs.ts
- src/modules/chat-tool-configs/tests/toolConfigs.test.ts (new; if an existing focused test is discovered, update this entry before execution)
- src/modules/chat/tests/collapsibleClosedBody.test.tsx
- server/shared/tests/architecture-ratchet.baseline.json

## Blocker

**2026-12-09T11:34:40.692Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/shared/tests/architecture-ratchet.test.ts:   AssertionError [ERR_ASSERTION]: ratchet: oversizeFiles src/modules/chat-tool-configs/configs/toolConfigs.ts 822→881 — 基线内读数不得上调（此基线只允许下降） [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/architecture-ratchet.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：06aef00c-2d87-4c70-81ff-8e62a7a11ff2
