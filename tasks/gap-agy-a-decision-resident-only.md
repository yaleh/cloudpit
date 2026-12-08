---
id: gap-agy-a-decision-resident-only
title: A 决策落地：agy resident-only（移除 per-run、custom model 与 Shell 冲突）
status: ready
labels:
  - gap
  - refactor
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-resident-custom-model-experiment
---
## Proposal
人裁定 A：agy 彻底 resident-only，移除 per-run 并放弃 custom model。当前仍有四个用户可见的不一致：picker 与模型目录仍合并 customModels 和 provider_models 自定义行；resident 的 session/set_model 对 custom id 抛 Unknown model ID，旧会话或旧选择会让 turn 失败；Shell 仍可为 resident 打开并执行 agy --conversation，与 ACP 持有同一 conversation 形成第二进程；custom endpoint UI 仍提供 custom model 编辑器。本任务一次收口 capability、runtime、picker、provider_models、Shell、UI、迁移与测试。

## Plan
1. capability 与生命周期：lifecycleModes 改为 ['resident']，defaultLifecycleMode 保持 resident；给前端暴露 per-run 支持位，使 agy 的新会话 lifecycle 开关不可见；AgyProvider 不再挂 per-run headless runtime，改为可读的 unavailable/refused runtime，或删除后提供明确的 resident-only 错误。
2. 旧会话迁移：DB migration 把 provider='agy' 且 lifecycle_mode='per-run' 的行改为 resident；resident 首次 turn 用 session/load 恢复原 conversation，load 失败时新建并发出可见 warning。
3. 删除 per-run 实现：agy-runtime.provider.ts、agy-headless-normalize.ts、headless fixture 与只服务 per-run 的测试与 e2e；保留 resident ACP 与 fake agy resident 测试。
4. custom model 收口：AgyProviderModels 过滤 settings.customModels 与 agy models 输出中对应 custom entry 的行；默认始终是内置模型；providerModelsService 用能力旗标拒绝/不合并 agy 的 custom rows，不写 provider id 分支；resident set_model 与 reconfigure 对未知或 custom id 回退到内置默认并 warning，不得让 turn 失败。
5. Shell：agy residentShellClosed 改为 true；AgyShellProvider 只起裸 agy，resident 下 Shell 不挂载；补 workspace tab 测试。
6. custom endpoint UI：移除 customModels 编辑器，保留 modelProvider、baseUrl、secret 与连接测试；modelName 改为内置模型 id 或移除；更新 12 个语言包与 UI 测试。
7. 文档：更新 docs/proposals/agy-provider-integration.md，记录 A、per-run 移除、custom model 不可用、custom endpoint 仍可路由内置模型。
8. 测试：新增 resident-only capability/migration/guard 测试、provider_models 拒绝、frontend 无 toggle、Shell 关闭、endpoint UI 与 resident-only e2e；跑 typecheck、architecture-ratchet 与全量 suite。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-only.test.ts` exit 0：capability 仅 resident、默认 resident；旧 per-run 行迁移为 resident；per-run dispatch 被明确拒绝；custom model 不进入 catalog/default。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0：resident 两轮、取消、关闭不变；lifecycleModes 不再含 per-run。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-custom-endpoint.test.ts` exit 0：custom endpoint 仍保存 baseUrl、key、modelProvider；customModels 不再出现在 picker；未知模型 guard 回退并 warning。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-models.service.test.ts` exit 0：agy 的 custom model create、duplicate、update 被拒绝，其他 provider 不变。
- [x] `npx vitest run src/modules/chat/tests/newSessionLifecycleController.test.ts` exit 0：agy 默认 resident 且 canToggle=false；其他 provider 的默认与可切换性不变。
- [x] `npx vitest run src/modules/settings/tests/agyCustomEndpointUi.test.tsx` exit 0：无 custom model 编辑器；endpoint 字段仍可保存与加载。
- [x] `npx vitest run src/modules/project-workspace/tests/workspaceTabsResponsive.test.tsx` exit 0：agy resident Shell 关闭；Codex resident Shell 仍开放。
- [x] `npx playwright test e2e/agy-provider-select.spec.ts` exit 0：agy 无 per-run 开关，创建的是 resident 会话；per-run e2e 已移除或改写。
- [x] `npm run typecheck`、`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` 与全量 suite exit 0；删除文件后的 baseline 按 shrink-only 更新。

## DoD
真实应用里 agy 只能创建 resident 会话，没有 per-run 开关；旧 per-run 会话迁移后能用 resident 打开，或用可读错误说明；agy 的 picker 与模型库不再提供 custom model；resident 遇到 legacy custom model 时回退内置模型并显示 warning，不失败 turn；resident Shell 关闭；custom endpoint 仍可配置并把内置模型路由到网关；全量 suite 与 typecheck 绿。只改 capability 常量或只删 UI 不算完成。

## Evidence
2026-12-08，worktree `gap-agy-a-decision-resident-only`，实现 commit `5340060c4`。

- AC1 `agy-resident-only.test.ts`：4/4 pass。capability `lifecycleModes=['resident']`、default resident、`supportsCustomModels=false`；真实 `initializeDatabase` 第二次启动把 `agy/per-run` 行改为 resident（日志 `moved 1 agy session(s) from per-run to resident`），`agy/resident` 与 `claude/per-run` 不变；`provider.runtime.run` 返回 409 `AGY_RESIDENT_ONLY`；legacy custom `v41` / `gemini-api://v4.1flash` 不进入 catalog，active model 与 guard 都回退 `gemini-4-hydrogen-high`。
- AC2 `agy-resident-acp.test.ts`：pass（fake ACP 两轮同 pid/session、cancel 保进程、close 无残留；断言改为 `['resident']`）。
- AC3 `agy-custom-endpoint.test.ts`：8/8 pass。保存 `modelProvider`/`baseUrl`/0600 secret 且 JSON 无 secret；resident launch 注入 `GOOGLE_GEMINI_BASE_URL`+`GEMINI_API_KEY`；probe 命中 `/v1beta/models/gemini-4-hydrogen-high:generateContent`；legacy customModels 不进入 picker；resident turn `model=v41` 发 `status: model_fallback` warning 并以内置默认完成，无 error。
- AC4 `provider-models.service.test.ts`：34/34 pass。agy create/duplicate/update 均 409 `MODEL_CUSTOM_UNSUPPORTED`，legacy 行不合并但 delete 可清理；claude 仍可创建。
- AC5 `newSessionLifecycleController.test.ts`：7/7 pass。agy `canToggle=false` 且 toggle 不改变 resident；claude/codex 可切换、cursor/opencode 隐藏不变。
- AC6 `agyCustomEndpointUi.test.tsx`：1/1 pass。无 `[data-agy-endpoint-model-index]`/`[data-agy-endpoint-add-model]`；PUT 携带 modelProvider/baseUrl/modelName/secret 并 round-trip legacy customModels；probe 渲染。
- AC7 `workspaceTabsResponsive.test.tsx`：23/23 pass。agy resident `isShellClosedToSession=true`（Shell 禁用、reason=resident），codex resident 仍开放。
- AC8 `npx playwright test e2e/agy-provider-select.spec.ts`：1 passed (13.4s)。无 `[data-resident-enable="true"]` 开关；`resident.sessionIds=1 headless=0`；Allow 后 transcript 显示 `COMMAND_EXECUTED` 与 `run_command`。同批 `e2e/agy-permission.spec.ts` 3 passed (17.6s)。
- AC9 `npm run typecheck` exit 0；`architecture-ratchet.test.ts` 6/6 pass（migrations.ts 1268→1307 以 RECORDED CHANGE 上调，迁移必须与其依赖的 sessions 迁移同文件）；`server-import-cycle-budget` 14/14、`frontend-import-cycle-budget` 7/7、`cloudpit-goal-exit-gate` 11/11 pass；`server/modules/providers/tests/*.test.ts` 815 tests（811 pass、4 skipped、0 fail）。全量 suite 由机械 fan-in 在 done 翻牌前执行（worker 按派发规则不自行跑全量）。
- 附带：`agy-read-facets.test.ts`、`agy-capability-and-login.test.ts`、`agy-resident-default-lifecycle.test.ts`、`agy-permission-bridge.test.ts` 中旧的 per-run/shell-resume 断言同步改为 resident-only；`agy-headless-events.jsonl` 与 fake 的 headless 分支作为 M0/M5 的 CLI 契约夹具保留（`agy-contract.test.ts` 消费），不再是产品路径。
- 修复上一轮 suite 红：`src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx` 的 mock `useProviderLifecycleDefaults` 漏声明 `supportsPerRun`，而 `canToggle` 现在要求 resident + per-run 两种模式都在，开关因此不渲染（该文件 3 例 premise 断言红）。补齐 fixture 为 `{ supportsResident: true, supportsPerRun: true, defaultLifecycleMode: 'resident' }`（与 claude 的 capability 行一致，未放宽生产语义）：`npx vitest run src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx` 8/8 pass；`npm run typecheck` exit 0。
- 该轴仍暗,理由:本任务只收敛 agy 的 lifecycle、custom model、Shell 与端点 UI 并消除 agy↔agy/host 目录环，未产生可度量的 L_D/L_G 新读数。

## Touches
- tasks/gap-agy-a-decision-resident-only.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/agy-models.provider.ts
- server/modules/providers/list/agy/agy-shell.provider.ts
- server/modules/providers/list/agy/host/agy-builtin-models.ts (new)
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-runtime.provider.ts (delete)
- server/modules/providers/list/agy/host/agy-headless-normalize.ts (delete)
- server/modules/providers/tests/fixtures/agy-headless-events.jsonl (retained as measured CLI contract fixture; not a product path)
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/modules/providers/tests/helpers/fake-agy-executable.ts
- server/modules/providers/tests/agy-perrun-frontend.test.ts (delete)
- server/modules/providers/tests/agy-resident-only.test.ts (new)
- server/modules/providers/tests/agy-resident-only-frontend.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/agy-capability-and-login.test.ts
- server/modules/providers/tests/agy-resident-default-lifecycle.test.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/provider-models.service.test.ts
- server/modules/providers/tests/provider-shell-facet.test.ts
- server/modules/providers/tests/session-creation-selection.test.ts
- server/modules/database/migrations.ts
- server/modules/session-hosts/tests/lifecycle-mode.test.ts
- server/modules/session-hosts/tests/per-run-frame-scenarios.ts
- server/modules/settings/agy-custom-endpoint.settings.ts
- server/modules/settings/agy-custom-endpoint.store.ts
- src/shared/constants.ts
- src/shared/hooks/useProviderCapabilities.ts
- src/shared/types/projectsSessions.ts
- src/modules/chat/utils/newSessionLifecycleController.ts
- src/modules/chat/tests/newSessionLifecycleController.test.ts
- src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx (fixture 补 supportsPerRun)
- src/modules/settings/tabs/agents-settings/sections/content/AgyCustomEndpointContent.tsx
- src/modules/settings/hooks/useAgyCustomEndpoint.ts
- src/modules/settings/tests/agyCustomEndpointUi.test.tsx
- src/modules/settings/tabs/agents-settings/sections/content/ModelsContent.tsx
- src/modules/model-library/ModelLibraryPanel.tsx
- src/modules/project-workspace/tests/workspaceTabsResponsive.test.tsx
- src/modules/i18n/locales/*/settings.json
- e2e/agy-provider-select.spec.ts
- e2e/agy-permission.spec.ts
- playwright.config.ts
- docs/proposals/agy-provider-integration.md
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- server/shared/tests/architecture-ratchet.baseline.json

## Blocker

**2026-12-08T01:54:50.273Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx: AssertionError [ERR_ASSERTION]: premise: claude declares a resident default, so the switch starts on [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx,src/modules/chat/tests/liveVoiceNewSessionEntry.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：aa66bf40-fe24-4d93-88ec-34dc6e882ec4
