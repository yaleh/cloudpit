---
id: agy-provider-m4-custom-gemini-endpoint
title: agy provider M4：Gemini-compatible 自定义端点（settings、secret、launch env）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-provider-m3-permission-bridge
goal_ac: AC-485
---
## Proposal
把 agy 的 Gemini-compatible 自定义端点纳入 Settings。2026-12-04 的会话 1882522c 在 agy 1.5.22 上实测：`modelProvider` 设为 `gemini`、`customModelsConfig.customModels` 用对象形式、`modelName` 用 `gemini-api://v4.1flash`、`GEMINI_API_KEY` 与 `GOOGLE_GEMINI_BASE_URL` 指向 LiteLLM 后，文本与单次 `run_command` 成功；多步工具与 `read_file` 回传失败，1.5.25 尚未复测。本任务把这条能力做成可配置面与可验证的 launch env，并把多步边界如实记录，不承诺 OpenAI 或 Anthropic 兼容。

## Plan
1. 新建 agy 自定义端点的 settings schema、store、service 与路由，字段镜像 `modelProvider`、`customModelsConfig.customModels`、`GEMINI_API_KEY`、`GOOGLE_GEMINI_BASE_URL`。
2. secret 走现有 secret 存储约定，文件 0600 且只写；读回只返回掩码与来源，不返回明文。
3. 在 resident launch 与 models 解析里注入这些值；模型条目只引用端点 id，不在会话里落明文。
4. 前端新增 Settings 表单与 hook，支持对象形式的 customModels、连接测试与错误展示。
5. 测试 `agy-custom-endpoint.test.ts` 用 mock Gemini 端点验证路径、鉴权头、模型名与 body；再做一次真实 LiteLLM 单轮与多步读数，失败边界写入 Evidence。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0，mock 端点收到正确路径、`x-goog-api-key` 与模型名。
- [ ] settings 写入对象形式的 `customModels`，读回不泄露 secret；secret 文件权限为 0600。
- [ ] 真实 LiteLLM 单轮生成成功；多步工具 round-trip 的实测结果写入 Evidence，失败则明确标 not-evaluated，不写成已支持。
- [ ] Settings 页面可以保存、重新加载并展示连接测试结果；12 个语言包含新文案。
- [ ] `npm run typecheck` 与相关 settings 测试 exit 0。

## DoD
在真实应用里通过 Settings 配置一个 Gemini-compatible 端点，保存后发起一轮 agy 会话，请求真实到达该端点并返回结果；secret 不出现在响应或日志；多步工具边界有可复跑的读数。只写配置文件或只做 mock 不算完成。

## Touches
- tasks/agy-provider-m4-custom-gemini-endpoint.md
- server/modules/settings/agy-custom-endpoint.settings.ts (new)
- server/modules/settings/agy-custom-endpoint.service.ts (new)
- server/modules/settings/agy-custom-endpoint.store.ts (new)
- server/modules/settings/settings.routes.ts
- server/modules/settings/settings.module.ts
- server/modules/settings/index.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/settings/tests/agy-custom-endpoint.test.ts (new)
- src/modules/settings/hooks/useAgyCustomEndpoint.ts (new)
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent.tsx (new)
- src/modules/settings/tests/agyCustomEndpointUi.test.tsx (new)
- src/modules/i18n/locales/*/settings.json
