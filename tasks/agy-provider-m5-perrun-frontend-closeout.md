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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-perrun-frontend.test.ts` exit 0，headless 两轮同 conversation、软拒绝不伪装成功、descriptor 与 i18n 键齐全。
- [ ] `npm run typecheck` exit 0。
- [ ] `npm run test:server` 全量 suite 绿，架构棘轮与 goal exit gate 基线更新后不红。
- [ ] 12 个语言包都含 agy 的 messageTypes、readyPrompt、MCP 与 account 文案；API 文档 provider order 含 agy。
- [ ] `npx playwright test e2e/agy-provider-select.spec.ts` exit 0，真实页面能选中 Antigravity 并完成一轮 per-run。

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
