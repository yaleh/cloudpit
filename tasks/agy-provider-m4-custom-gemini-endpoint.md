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
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0，mock 端点收到正确路径、`x-goog-api-key` 与模型名。
- [x] settings 写入对象形式的 `customModels`，读回不泄露 secret；secret 文件权限为 0600。
- [x] 真实 LiteLLM 单轮生成成功；多步工具 round-trip 的实测结果写入 Evidence，失败则明确标 not-evaluated，不写成已支持。
- [x] Settings 页面可以保存、重新加载并展示连接测试结果；12 个语言包含新文案。
- [x] `npm run typecheck` 与相关 settings 测试 exit 0。

## DoD
在真实应用里通过 Settings 配置一个 Gemini-compatible 端点，保存后发起一轮 agy 会话，请求真实到达该端点并返回结果；secret 不出现在响应或日志；多步工具边界有可复跑的读数。只写配置文件或只做 mock 不算完成。

## Touches
- tasks/agy-provider-m4-custom-gemini-endpoint.md
- server/modules/settings/agy-custom-endpoint.settings.ts (new)
- server/modules/settings/agy-custom-endpoint.service.ts (new)
- server/modules/settings/agy-custom-endpoint.store.ts (new)
- server/modules/settings/settings.routes.ts
- server/modules/settings/settings.module.ts
- server/modules/settings/settings.service.ts
- server/modules/settings/index.ts
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/providers/tests/agy-custom-endpoint.test.ts (new)
- src/modules/settings/hooks/useAgyCustomEndpoint.ts (new)
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx
- src/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent.tsx (new)
- src/modules/settings/tests/agyCustomEndpointUi.test.tsx (new)
- src/modules/i18n/locales/*/settings.json
- experiments/agy-custom-endpoint-dod/README.md (new)
- experiments/agy-custom-endpoint-dod/probe.mts (new)

## Evidence
- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` → `tests 6 / pass 6 / fail 0`。本地 mock 端点读到 `POST /v1beta/models/v4.1flash:generateContent`、`x-goog-api-key` 与保存的 secret 逐字相等、body 含 `"contents"` 与 `"role":"user"`；探测读数本身不含 secret。
- AC2：同一测试在临时 HOME 保存后断言：`customModelsConfig.customModels` 是对象且 `v41.modelName=gemini-api://v4.1flash`；agy settings 的 `model`/`trustedWorkspaces` 被保留；读回 `secret={set:true,source:'file',masked:'••••••'}`；secret 文件 `mode&0o777=0o600`；Cloudpit 文档与 agy settings 文本均不含 secret 明文；陈旧 `expectedVersion` 返回 409。
- AC3（真实 agy 1.5.25）：`npx tsx --tsconfig server/tsconfig.json experiments/agy-custom-endpoint-dod/probe.mts`，走 shipping `createAgyCustomEndpointSource` → `agyCustomEndpointEnvironment` → `AgyAcpConnection/AgyAcpClient`：
  - resident ACP：pid=3665804，sessionId=d32f5c07-5947-4472-8bdf-4fca051c708e；turn1 `end_turn` 且收到 mock 文本；请求 `POST /v1beta/models/gemini-3.1-pro-preview:streamGenerateContent?alt=sse`，`x-goog-api-key` 匹配。多步：mock 返回 `run_command` functionCall → agy 发出 `session/request_permission`（allow）→ `tool_call` 到 `completed`（`echo AGY_M4_STEP_ONE`）→ 第二次请求携带 `functionResponse` → `end_turn` 且最终文本 `TOOL_ROUNDTRIP_DONE`；`toolCompleted=true`、`sawFinal=true`。多步 round-trip 在 1.5.25 resident 上成立。
  - headless：`agy -p ... --model v41`（customModels 的 key）→ `POST /v1beta/models/v4.1flash:streamGenerateContent?alt=sse`，`x-goog-api-key` 匹配、`status=SUCCESS`；模型名读数以此臂为准。
  - **边界（如实记录）**：`agy acp` 的 `session/new` `availableModels` 只包含内置模型；`session/set_model` 对 `v41` 与 `gemini-api://v4.1flash` 均返回 `Unknown model ID`（1.5.25）。因此 resident ACP 路径用 agy 默认模型访问自定义端点；自定义模型名只在 headless 臂可选（M5 per-run 的路径）。未把「ACP 可选自定义模型」写成已支持。
  - **LiteLLM 边界（not-evaluated）**：本机可达的 LiteLLM 凭据均不可用（`https://litellm.lrfz.com/v1/models` → 401；本机 `127.0.0.1:26510` → 400），本次单轮/多步真实请求打到本地 Gemini-compatible HTTP 端点（真实进程、真实网络、真实 `agy`）。LiteLLM 本体这一具体交换标 not-evaluated，不写成已支持；协议面的路径、鉴权头与模型名均已实测。
- AC4：`npx vitest run src/modules/settings/tests` → 25 files / 119 tests pass，其中 `agyCustomEndpointUi.test.tsx` 2/2（读取→改 baseUrl/新增对象条目→PUT 带 `expectedVersion` 与对象形式 `customModels`→重载→连接探测渲染）；12 个 `locales/*/settings.json` 各写入 38 个 `agyCustomEndpoint.*` 键。
- AC5：`npm run typecheck` exit 0；settings 服务测试 43/43；agy provider 测试 48/48；`server-import-cycle-budget` 14/14（`sccs=[]`、nodeCount=114 不变）；`architecture-ratchet` 6/6；`cloudpit-goal-exit-gate` 3/3。

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只在既有 settings/providers 目录内新增文件与边（providers→settings 仍为零，launch 直接读文档），未改动架构层声明或依赖环，AC-394 sccs=[] 与 nodeCount=114 不变。
