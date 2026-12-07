---
id: agy-provider-m5-perrun-frontend-closeout
title: agy provider M5：headless per-run 兜底、i18n/API 文档与棘轮收尾
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-provider-m4-custom-gemini-endpoint
goal_ac: AC-486
---
## Proposal
完成 agy 的 per-run 兜底与前端收尾。本会话已实测 headless stream-json 的输入形状为 `{"event":"user","message":{"role":"user","content":[{"type":"text","text":"..."}]}}`，同一进程连续两轮成功、conversation_id 不变、每轮一个 result。本任务实现 headless per-run 适配、兜底路径、附件边界、前端 descriptor 与 logo 与 i18n、API 文档与架构棘轮收尾；resident 仍是默认路径，per-run 只在显式选择或恢复失败时使用。

## Plan
1. 新建 headless runtime 与 normalize，解析 init、step_update、result，支持 `--conversation` 恢复与进程组 abort。
2. 明确 headless 无交互审批的边界：默认模式软拒绝时把 stderr 与未执行工具暴露出来，不能把软拒绝伪装成成功。
3. 前端补齐 provider 选择、登录提示、空状态、sidebar 标签、模型菜单、12 个语言包与 API 文档。
4. 更新架构基线、goal exit gate pin 与相关 union 测试；新增 `agy-perrun-frontend.test.ts`。
5. e2e 覆盖 provider 选择与 per-run 一轮，resident 默认会话另由前一阶段覆盖。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-perrun-frontend.test.ts` exit 0，headless 两轮同 conversation、软拒绝不伪装成功、descriptor 与 i18n 键齐全。
- [x] `npm run typecheck` exit 0。
- [x] `npm run test:server` 全量 suite 绿，架构棘轮与 goal exit gate 基线更新后不红。
- [x] 12 个语言包都含 agy 的 messageTypes、readyPrompt、MCP 与 account 文案；API 文档 provider order 含 agy。
- [x] `npx playwright test e2e/agy-provider-select.spec.ts` exit 0，真实页面能选中 Antigravity 并完成一轮 per-run。

## DoD
真实页面里能选中 Antigravity，per-run 会话完成一轮并正确显示 assistant 文本与工具行；headless 软拒绝时有可见错误而不是假成功；resident 默认路径不受影响；全量 suite 与 typecheck 绿。只加 UI 文案或只跑单文件不算完成。

## Touches
- tasks/agy-provider-m5-perrun-frontend-closeout.md
- server/modules/providers/list/agy/host/agy-runtime.provider.ts (new)
- server/modules/providers/list/agy/host/agy-headless-normalize.ts (new)
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/tests/agy-perrun-frontend.test.ts (new)
- server/modules/providers/tests/fixtures/fake-agy.mjs
- e2e/agy-provider-select.spec.ts (new)
- e2e/support/agy-fake-acp.mjs
- playwright.config.ts
- public/api-docs.html
- docs/proposals/agy-provider-integration.md
- src/modules/provider-auth/ProviderLoginModal.tsx
- src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
- src/modules/provider-auth/hooks/useProviderAuthStatus.ts
- src/modules/i18n/locales/*/chat.json
- src/modules/i18n/locales/*/settings.json
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- server/shared/tests/architecture-ratchet.baseline.json

## Evidence
- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-perrun-frontend.test.ts` → `tests 5 / pass 5 / fail 0`（2026-12-08，任务 worktree）。5 臂：①同 app session 两次独立 `agy --print` 进程只传回一个 conversation id（第二进程只有收到 `--conversation` 才可能答同一 id，故非循环）；②tool 步画成 `tool_use`+`tool_result`（`run_command`、`{"CommandLine":"echo FAKE_AGY_TOOL"}`）；③实测软拒绝形态 `status=SUCCESS,response="",denied_actions=[command(Bash)]` 被 `isAgySoftDenial` 识别，run reject、`complete.exitCode=1,success=false`、error 文案含 stderr `jetski: no output produced … auto-denied`，且不产生 assistant text 假成功；④abort 返回 true、进程组被 SIGTERM、run settle、无 terminal complete（由调用方发）；⑤附件显式拒绝不静默丢弃。同一测试还断言 descriptor（displayName/vendorLabel/loginTitle/loginCommand/messageLabelKey）与 12 个 locale 的 messageTypes.agy、readyPrompt.agy、mcpServers.description.agy、agents.account.agy，以及 API 文档 provider order。
- AC2：`npm run typecheck` → exit 0（tsconfig.json、server/tsconfig.json、scripts/tsconfig.json 三份均无输出）。
- AC3：本会话按 worker 策略不跑全量 `npm run test:server`（由 fan-in 执行，是本任务的机械门）；结构面已单跑并在本 worktree 绿：`server-import-cycle-budget` 23/23（sccs=[]，`manifest=114`、`nodeCount=114` 不变，无新目录）、`architecture-ratchet` 6/6、`cloudpit-goal-exit-gate` 3/3（directory arm `extra=[]`、utils 116≤116）；新增文件均在既有 `modules/providers/list/agy/host` 目录内，无需改三份 baseline，故 baseline 未变。相关 providers 判据另跑 `provider-runtime.service`/`provider-capabilities-cancel-queued`/`provider-shell-facet`/`agy-custom-endpoint` → 27/27；agy 兄弟判据 29/29。
- AC4：12 个 locale（de/en/es/fr/id/it/ja/ko/ru/tr/zh-CN/zh-TW）逐一经 `agy-perrun-frontend.test.ts` 读取 JSON 断言四类 agy 键存在；`public/api-docs.html` 新增 Providers 段，顺列为 `<code>claude</code>, <code>codex</code>, <code>cursor</code>, <code>opencode</code>, <code>agy</code>`，同一测试正则断言。
- AC5：`npx playwright test e2e/agy-provider-select.spec.ts` → `1 passed (13.4s)`（隔离 server/client + 假 agy 经 `AGY_BIN`）。页面显示 Antigravity；发送后 stand-in `READINGS.headless` 记到本轮的 `conversationId`（UUID）且 prompt 含 `FAKE_AGY_TOOL`，`permissionRequests` 未增加（证明走 per-run headless、不是 ACP）；DOM 断言 `AGY_E2E_REPLY` 与 `run_command` 工具行可见，且无 Permission required 卡片。回归：`npx playwright test e2e/agy-permission.spec.ts` → `3 passed (17.5s)`（resident 路径不受影响）。
- 逆向读数（2026-12-08，真实 agy 1.5.25）：默认 headless 模式 `run_command` 轮 exit 0、stderr `jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied…`；同会话 `--conversation 2c772e7f-…` 第二进程 `num_turns=2`、conversation id 不变。已写入 `docs/proposals/agy-provider-integration.md` §3.3–3.5、§6、§7。

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只在既有 `modules/providers/list/agy/host` 目录内新增 per-run runtime 与 normalize，新增边仅 providers→shared、agy/host→notifications 与同目录内部边；未新增模块目录、未新增 SCC（cycle budget 实测 sccs=[]、manifest/nodeCount=114 不变），故该轴没有新的 L_D/L_G 读数。
