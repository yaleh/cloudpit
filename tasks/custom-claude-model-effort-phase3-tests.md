---
id: custom-claude-model-effort-phase3-tests
title: Claude 自定义模型 effort Phase 3：测试（DB / service / route / UI / composer /
  runtime sdkOptions 与请求体）
status: ready
labels:
  - test
  - provider-model
  - effort
  - claude
parent: null
children: []
extra:
  schema: execution
depends_on:
  - custom-claude-model-effort-phase1-backend
  - custom-claude-model-effort-phase2-model-library
---
## Proposal

Phase 1 与 Phase 2 完成后，需要把语义钉死并证明运行时真的把 effort 送出去。本任务只加测试与必要的基线行，不改产品代码（发现缺陷时退回对应 Phase，不在测试任务里改实现）。

测试面：

- **DB / repository**：扩展 `server/modules/database/tests/provider-models.db.integration.test.ts`。钉住 fresh schema 与迁移后都有 `effort_values` / `effort_default`；连续两次迁移幂等；老行 NULL；create/update 的 JSON 编解码；`undefined` 保留、`null` 清空；坏 JSON 读回 `null` 不抛错。
- **Service**：扩展 `server/modules/providers/tests/provider-models.service.test.ts`。钉住 merged catalog 的自定义 option 带 `effort`、catalog 带 `EFFORT_LEVELS`；Claude 接受五项、拒绝 `ultracode`/`minimal`；Cursor/CodeBuddy/agy 的自定义 effort 被拒；duplicate 在省略 effort 时继承源行。
- **Route**：扩展 `server/modules/providers/tests/provider.routes.test.ts`。钉住 `effort: null` 清空、`undefined` 保留；values 空串/非字符串/重复/超过 32 项 → 400；default 不在 values → 400；合法 payload 原样进入 service。
- **Model Library UI**：扩展 `src/modules/model-library/tests/modelLibraryDuplicate.test.tsx`，或新增 `src/modules/model-library/tests/customModelEffort.test.tsx`（二选一，优先扩展现有文件，避免新文件）。钉住 Claude 五项且顺序正确、Cursor 不渲染、create/update/duplicate payload、清空为 null、行摘要、Use Claude levels。
- **Composer 状态**：扩展 `src/modules/chat/tests/chatProviderModels.test.ts`。用带 `effort.values` 的自定义 option 驱动 `useChatProviderState`，断言 `currentProviderEffortOptions` 只含声明的 levels，切到无 effort 模型时为空。
- **Runtime 1（Cloudpit → SDK）**：扩展 `server/modules/providers/tests/model-spawn-env.test.ts`。用 `mapCliOptionsToSDK({ model: 'custom-model', effort: 'high', effortModels: mergedCatalog })` 断言 `sdkOptions.effort === 'high'`；无声明模型传 effort 时 `sdkOptions.effort` 不存在。
- **Runtime 2（SDK → HTTP 请求体）**：在同一个测试文件里加一个 gated 的真实 CLI 契约测试：启动本地 recording HTTP server，把它设为 `ANTHROPIC_BASE_URL`，用真实 `claude` CLI / SDK 发一轮，记录 `/v1/messages` body，断言 `output_config.effort` 等于所选 level、且带 `thinking:{type:'adaptive'}`。测试在 `claude` 不可用时 skip（不把环境缺失写成红），并确保不打印 API key。
- **Session 持久化**：扩展 `server/modules/providers/tests/provider.routes.test.ts` 或 `session-creation-selection.test.ts`，断言 `active-effort` 写入 `sessions.effort`，以及创建会话时携带的 effort 进入 `SessionLaunchSelection`。

负控（每条都要先提交实现再变异，记录逐字失败行）：

- 删掉 `toCustomProviderModelOption` 的 `effort` 输出 → service/merge 测试红。
- 删掉 `applyClaudeEffort` 写入或 `resolveClaudeEffort` 的允许集 → runtime 1/2 红。
- 删掉 route 的 `parseCustomProviderModelEffort` → route 负例红。
- 删掉 UI 的 `buildEffortInput` → UI payload 测试红。

## Plan

1. 先写 DB/repository 与 service 测试，跑指定文件确认红/绿符合预期。
2. 写 route 与 session 持久化测试。
3. 写 Model Library UI 测试（优先在 `modelLibraryDuplicate.test.tsx` 内加 describe）。
4. 写 composer 状态测试。
5. 写 runtime 1 与 gated runtime 2；runtime 2 只在 `claude` 可用时跑。
6. 逐条做负控并记录失败行；恢复后全绿。
7. 跑 `npm run typecheck`、`npm run lint`、相关 server 测试与 `npm run test:client`；若新增 server test 文件，补 `scripts/suite-duration-baseline.tsv` 一行并在 Notes 写明实测毫秒数。

## AC

- [ ] AC1 DB 测试绿：迁移前后列存在、两次迁移幂等、老行 NULL、create/read/update/delete 的 effort 编解码与 `undefined`/`null` 语义全部被钉住；坏 JSON 读回 null。
- [ ] AC2 Service 测试绿：自定义 option 的 `effort` 形状、`EFFORT_LEVELS`、Claude 五项、非法 level 400、Cursor/CodeBuddy/agy 拒绝、duplicate 继承全部有断言。
- [ ] AC3 Route 测试绿：`null`/`undefined`、空串/非字符串/重复/超 32 项/default 不在 values 的负例各有 400 code；合法 payload 进入 service。
- [ ] AC4 UI 测试绿：Claude 显示五项且顺序等于 `EFFORT_LEVELS`；Cursor 不显示；create/update/duplicate payload；清空为 null；行摘要；Use Claude levels。
- [ ] AC5 Composer 测试绿：自定义模型的 `effort.values` 驱动 `currentProviderEffortOptions`；无 effort 模型为空。
- [ ] AC6 Runtime 1 绿：`mapCliOptionsToSDK` 对带 effort 声明的自定义模型写入 `sdkOptions.effort`；未声明时不写。
- [ ] AC7 Runtime 2 绿（gated）：真实 CLI 发出的 `/v1/messages` body 含 `output_config.effort` 与 `thinking.type='adaptive'`；`claude` 不可用时 skip 而不是 fail。
- [ ] AC8 负控承重：四处变异各自让对应测试确定性变红，恢复后复跑绿；Notes 记录每个失败的文件:行与断言。
- [ ] AC9 全量质量：`npm run typecheck`、`npm run lint`、相关 server 测试、`npm run test:client` 退出 0；新增 server 测试文件（如有）已在 `scripts/suite-duration-baseline.tsv` 补实测行。

## DoD

测试在净检出上可复现：指定测试文件全部绿，负控各自红在预期的断言上；runtime 2 用真实 `claude` CLI + 本地 recording server 证明请求体字段，而不是只断言内部对象。完成记录写明：哪些测试是 hermetic、哪些是 gated live；live 测试不依赖 LiteLLM 凭据、不打印 key；若发现 Phase 1/2 的产品缺陷，任务退回对应 Phase 而不是在测试里放宽断言。

⛔ 不得用 skip/only/放宽断言来换绿；不得把“接受了字段”当成“上游效果已证明”；不得把 runtime 2 写成依赖当前用户 LiteLLM key 的测试。

## Touches

- server/modules/database/tests/provider-models.db.integration.test.ts
- server/modules/providers/tests/provider-models.service.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/modules/providers/tests/model-spawn-env.test.ts
- server/modules/providers/tests/session-creation-selection.test.ts
- src/modules/model-library/tests/modelLibraryDuplicate.test.tsx
- src/modules/chat/tests/chatProviderModels.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/custom-claude-model-effort-phase3-tests.md
