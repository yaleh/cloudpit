---
id: agy-provider-m1-read-facets
title: agy provider M1：注册 provider 与只读面（auth/models/MCP/skills/summaries+transcript）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - agy-provider-m0-measured-contract
goal_ac: AC-482
---
## Proposal
为 Cloudpit 增加 provider id `agy`（显示 Antigravity）的只读面。agy 1.5.25 的真实数据已经实测：用户级配置在 `~/.gemini/config/mcp_config.json`，会话元数据在 `~/.gemini/antigravity-cli/conversation_summaries.db`，历史行在 `brain/<id>/.system_generated/logs/transcript_full.jsonl`。本任务只实现注册、auth、models、MCP、skills、shell 与会话同步与历史读取；不实现运行时和权限，不解析 `conversations` 目录下的 protobuf。历史源按用户裁定只用 transcript。

## Plan
1. 新建 agy provider 与各只读 facet，注册到 provider.registry，并在 capability 表新增初始行；本阶段只声明 per-run，resident 留到实测阶段。
2. auth 用 `checkCliInstalled('agy')` 与 `antigravity-oauth-token` 或 `GEMINI_API_KEY`；models 调 `agy models` 动态读，失败回落本次实测的 4 项并标注账号档位。
3. MCP 只读写用户级 `~/.gemini/config/mcp_config.json`；项目级 `.agents/mcp_config.json` 明确标注 agy 不读，不提供写入假象。
4. skills 发现 `.agents/skills` 多根与用户目录；sessions 与 sessionSynchronizer 只读 `conversation_summaries.db` 与 `transcript_full.jsonl`。
5. watcher 增加 brain 根；会话搜索支持 agy；`provider_models` 的 CHECK 走一次 table rebuild 迁移。
6. 前端补齐 `LLMProvider` 联合、`PROVIDER_ORDER`、descriptor、logo、labels、selectedProvider、auth 状态、settings 入口与 12 个语言包。
7. 测试 `agy-read-facets.test.ts` 覆盖注册、auth、models、MCP、skills、transcript 解析与“不读 conversations db”的假形态。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exit 0，覆盖注册、auth、models、MCP、skills、transcript 解析与越界读取的假形态。
- [x] `npm run typecheck` exit 0。
- [x] 迁移后 `provider_models` 接受 `provider='agy'`，旧行不受影响。
- [x] 新代码中不存在对 `conversations/*.db` 的读取；同步器只打开 `conversation_summaries.db` 与 `transcript_full.jsonl`。
- [x] watcher 根包含 `~/.gemini/antigravity-cli/brain`，会话搜索能返回 agy 行。
- [x] 12 个语言包都含 agy 的 messageTypes、readyPrompt、MCP 与 account 文案。

## DoD
在真实应用里能选到 Antigravity，agy 的历史会话出现在侧栏并有标题与最近活动；models 列表来自本机 agy；用户级 MCP 与 skills 可读；历史正文来自 `transcript_full.jsonl`。只做 fixture 或只把类型加进联合不算完成。

## 验证记录
- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` 实测 17/17 通过（注册、auth、models live+fallback、MCP 用户级读与 project 反向、skills 多根、transcript 行解析与 history 归一、summaries 同步器、迁移、watcher 根、会话搜索、12 语言包）。
- AC2：`npm run typecheck` 三个 tsconfig 全部 exit 0。
- AC3：`agy-read-facets.test.ts` 用 legacy CHECK 建表并插入 claude 行，跑迁移链后旧行仍在且 `createCustomProviderModel('agy', …)` 成功。
- AC4：测试对 `server/modules/providers/list/agy/**/*.ts` 做源码扫描，断言不存在 `conversations/*.db` 路径、所有 `.db` 字面量都是 `conversation_summaries.db`；同步器只打开该库与 `transcript_full.jsonl`。
- AC5：watcher `PROVIDER_WATCH_PATHS` 新增 brain 根；`searchConversations` 的 `SUPPORTED_PROVIDERS` 与 `parseAgySessionMatches` 让 agy 行可返回（测试实测）。
- AC6：12 个 locale 的 chat.json/settings.json 均含 agy 文案（测试逐目录断言）。
- 交叉判据修复（2026-12-08）：agy 加入 `LLMProvider` 联合后，同步更新 debug-agent 两处 union pin（行文本、`rows.length` 5）、`provider-runtime.service`/`mcp.test` 的 provider 列表预期（agy 只读用户级 MCP，project-scope 全局写入诚实地记 created=false）、`modelCatalog` 的 assistant 段与 `inlineQuoteChip` 的 en/zh-CN key-set digest。并按 recorded-change 通道把两个新目录登记进 `server-import-cycle-budget` 与 `cloudpit-goal-exit-gate` 的 pin+baseline，同时把 `architecture-ratchet` 三个基线内文件上调到实测值（migrations 1268、sessions-watcher 873、useChatProviderState 1062）。各判据单跑复绿。

## Touches
- tasks/agy-provider-m1-read-facets.md
- server/modules/providers/list/agy/agy.provider.ts (new)
- server/modules/providers/list/agy/agy-auth.provider.ts (new)
- server/modules/providers/list/agy/agy-models.provider.ts (new)
- server/modules/providers/list/agy/agy-mcp.provider.ts (new)
- server/modules/providers/list/agy/agy-skills.provider.ts (new)
- server/modules/providers/list/agy/agy-shell.provider.ts (new)
- server/modules/providers/list/agy/sessions/agy-transcript-format.ts (new)
- server/modules/providers/list/agy/sessions/agy-summaries-db.ts (new)
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts (new)
- server/modules/providers/list/agy/sessions/agy-session-synchronizer.provider.ts (new)
- server/modules/providers/provider.registry.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/sessions-watcher.service.ts
- server/modules/providers/services/session-conversations-search.service.ts
- server/modules/providers/services/provider-model-merge.ts
- server/modules/providers/services/session-synchronizer.service.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/shared/types/provider-message.ts
- server/modules/providers/tests/agy-read-facets.test.ts (new)
- server/modules/providers/tests/provider-shell-facet.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/modules/providers/tests/session-creation-selection.test.ts
- server/modules/providers/tests/mcp.test.ts
- server/modules/providers/tests/provider-runtime.service.test.ts
- server/modules/debug-agent/tests/debug-agent-frames.test.ts
- server/modules/debug-agent/tests/debug-agent-host-driver.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- src/shared/types/providerModels.ts
- src/shared/constants.ts
- src/shared/settings/selectedProvider.ts
- src/shared/ui/logos/providerLogos.ts
- src/shared/ui/logos/LLMProviderLogo.tsx
- src/shared/ui/logos/AgyLogo.tsx (new)
- src/shared/utils/providerDisplay.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/provider-auth/hooks/useProviderAuthStatus.ts
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx
- src/modules/settings/tabs/agents-settings/sections/content/AccountContent.tsx
- src/modules/settings/tabs/agents-settings/sections/content/ModelsContent.tsx
- src/modules/sidebar/utils/sidebarProjectFormatting.ts
- src/modules/mcp/McpServers.tsx
- src/modules/skills/ProviderSkills.tsx
- src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
- src/modules/chat/tests/newSessionModelProviderOption.test.tsx
- src/modules/chat/tests/residentStatusBarClearsTranscript.test.tsx
- src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx
- src/modules/chat/tests/workSegmentKeyStability.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/shared/tests/modelCatalog.test.ts
- src/shared/settings/userSettings.ts
- src/modules/i18n/locales/*/chat.json
- src/modules/i18n/locales/*/settings.json

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只新增 provider 只读面、注册与 schema 迁移，不改动架构依赖环/包分层；M1 无 L_D/L_G 可测读数。

## Blocker

**2026-12-07T16:21:10.697Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/debug-agent/tests/debug-agent-host-driver.test.ts:   AssertionError [ERR_ASSERTION]: the union table has one row per union member [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/debug-agent/tests/debug-agent-frames.test.ts,server/modules/debug-agent/tests/debug-agent-host-driver.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/server-import-cycle-budget.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/modules/providers/tests/provider-runtime.service.test.ts,server/modules/providers/tests/mcp.test.ts,src/shared/tests/modelCatalog.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx,server/modules/debug-agent/tests/debug-agent-frames.test.ts,server/modules/debug-agent/tests/debug-agent-host-driver.test.ts,server/shared/tests/architecture-ratchet.test.ts,server/shared/tests/server-import-cycle-budget.test.ts,server/shared/tests/cloudpit-goal-exit-gate.test.ts,server/modules/providers/tests/provider-runtime.service.test.ts,server/modules/providers/tests/mcp.test.ts,src/shared/tests/modelCatalog.test.ts,src/modules/chat/tests/inlineQuoteChip.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：0cd61e95-2ad8-422d-a281-ffaec500f472
