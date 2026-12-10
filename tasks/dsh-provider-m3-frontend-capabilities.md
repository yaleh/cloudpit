---
id: dsh-provider-m3-frontend-capabilities
title: DSH provider M3：capability matrix、descriptor、logo、MCP 表、model/effort
  picker 与 i18n
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m2-resident-acp
  - dsh-provider-m2b-permission-bridge
goal_ac: AC-498
---
## Proposal
Complete the DSH frontend integration from the verified provider capability contract. Expose only supported capabilities and model/effort choices; unsupported controls and actions must be absent, not merely disabled or relabeled. Keep DSH identity consistent across the descriptor, logo, model picker, MCP table, and all supported locales.

## Plan
Wire the provider capability matrix and descriptor into the existing settings and picker surfaces, add the DSH logo, model and effort options, and translate new user-visible strings across the 12 supported locales. Update the repository's existing server import-cycle and goal-exit ratchets plus actual provider-test pins discovered during implementation; do not invent pin files or weaken baselines. Verify with the dedicated frontend test, typecheck, and lint.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-frontend.test.ts` exits 0 and verifies capability-driven visibility, descriptor/logo identity, MCP table behavior, model and effort picker behavior, and complete DSH translations across 12 locales.
- [x] The same test verifies unsupported UI capabilities and actions are absent from rendered controls and action surfaces.
- [x] `npm run typecheck` exits 0.
- [x] `npm run lint` exits 0; existing provider tests and registered ratchets pass without invented pin paths or weakened baselines.

## DoD
The actual application renders the DSH provider consistently from its declared capabilities, with unsupported controls absent and model/effort choices sourced from the provider contract. All 12 locales contain the new strings, typecheck and lint pass, and existing provider pins and named repository ratchets are updated only to reflect measured structural changes.

## Evidence
Verified in the task worktree (branch `task/dsh-provider-m3-frontend-capabilities`, based on develop `3c4ef9bb9`):

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-frontend.test.ts` → 7/7 pass. The capability row is pinned field by field (`supportsImages/files/customModels/sessionForking/messageEditing/tokenUsage/permissionRequests` false; `supportsAbort/supportsEffort` true; `lifecycleModes ['resident']`; `defaultLifecycleMode resident`; `multiplexedHost true`; `liveReconfigure ['model','effort']`). The union/order/descriptor/logo/MCP tables/permission-preference/model+effort fallbacks all carry `dsh`; all 12 locales carry `messageTypes.dsh`, `providerSelection.readyPrompt.dsh`, `agents.account.dsh.description` and `mcpServers.description.dsh`; the unsupported surfaces are proven absent (attachment mode `none`, custom-model form gated on `descriptor.supportsCustomModels`, editing/forking read from the capability row, no rendered surface branches on `'dsh'`).
- Sibling provider criteria re-run green: `codebuddy-frontend`, `dsh-read-facets`, `provider-shell-facet` (23/23); `dsh-resident-acp`, `dsh-permission-bridge`, `dsh-contract` (20/20); `agy-capability-and-login` + `codebuddy-frontend` + `dsh-frontend` together (16/16); vitest `modelCatalog`, `codebuddy-descriptor`, `newSessionModelProviderOption`, `residentStatusBarClearsTranscript`, `workSegmentExpansionPersistence`, `workSegmentKeyStability`, `inlineQuoteChip` (37/37).
- `npm run test:client` → 433 files / 4030 passed, 1 skipped.
- `npm run typecheck` → exit 0 (client, server, scripts; includes the new criterion).
- `npm run lint` → exit 0 (warnings only).
- `architecture-ratchet.test.ts` → 6/6 pass. Adding DSH's model/effort fallbacks pushed `useChatProviderState.ts` past its 1447-line frozen reading (1447→1456), so the fallback mirrors were extracted into the sibling `providerFallbacks.ts` (pure data/helper; no mutable state, hooks or provider-id branches). The hook now reads them by import and sits at 1430 lines, below the baseline; the ratchet baseline is unchanged, not weakened.
- `server-import-cycle-budget.test.ts` (17/17) and `cloudpit-goal-exit-gate.test.ts` green without baseline edits: the new test sits in the existing `modules/providers/tests` directory, and `providerFallbacks.ts` is a same-directory leaf, so no directory pin changed and no package edge was added.
- `supportsPermissionRequests`/`unattendedTurns` stay `false`: the frontend contract keeps ACP permission requests not-evaluated for the UI (M2b's bridge is exercised by its own criterion; this milestone only exposes what the matrix declares).

## Touches
- `tasks/dsh-provider-m3-frontend-capabilities.md`
- `src/shared/types/providerModels.ts`
- `src/shared/constants.ts`
- `src/shared/ui/logos/providerLogos.ts`
- `src/shared/ui/logos/DshLogo.tsx (new)`
- `src/shared/settings/selectedProvider.ts`
- `src/shared/settings/userSettings.ts`
- `src/shared/tests/modelCatalog.test.ts`
- `src/shared/tests/codebuddy-descriptor.test.tsx`
- `src/modules/chat-session/hooks/useChatProviderState.ts`
- `src/modules/chat-session/hooks/providerFallbacks.ts (new)`
- `src/modules/chat/transcript/ProviderSelectionEmptyState.tsx`
- `src/modules/chat/tests/newSessionModelProviderOption.test.tsx`
- `src/modules/chat/tests/residentStatusBarClearsTranscript.test.tsx`
- `src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx`
- `src/modules/chat/tests/workSegmentKeyStability.test.tsx`
- `src/modules/chat/tests/inlineQuoteChip.test.tsx`
- `src/modules/mcp/McpServers.tsx`
- `src/modules/provider-auth/hooks/useProviderAuthStatus.ts`
- `src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx`
- `src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx`
- `src/modules/settings/tabs/agents-settings/sections/content/AccountContent.tsx`
- `src/modules/settings/tabs/agents-settings/sections/content/ModelsContent.tsx`
- `src/modules/sidebar/utils/sidebarProjectFormatting.ts`
- `src/modules/skills/ProviderSkills.tsx`
- `src/modules/i18n/locales/en/chat.json`
- `src/modules/i18n/locales/en/settings.json`
- `src/modules/i18n/locales/fr/chat.json`
- `src/modules/i18n/locales/fr/settings.json`
- `src/modules/i18n/locales/es/chat.json`
- `src/modules/i18n/locales/es/settings.json`
- `src/modules/i18n/locales/ko/chat.json`
- `src/modules/i18n/locales/ko/settings.json`
- `src/modules/i18n/locales/zh-CN/chat.json`
- `src/modules/i18n/locales/zh-CN/settings.json`
- `src/modules/i18n/locales/zh-TW/chat.json`
- `src/modules/i18n/locales/zh-TW/settings.json`
- `src/modules/i18n/locales/ja/chat.json`
- `src/modules/i18n/locales/ja/settings.json`
- `src/modules/i18n/locales/ru/chat.json`
- `src/modules/i18n/locales/ru/settings.json`
- `src/modules/i18n/locales/de/chat.json`
- `src/modules/i18n/locales/de/settings.json`
- `src/modules/i18n/locales/tr/chat.json`
- `src/modules/i18n/locales/tr/settings.json`
- `src/modules/i18n/locales/it/chat.json`
- `src/modules/i18n/locales/it/settings.json`
- `src/modules/i18n/locales/id/chat.json`
- `src/modules/i18n/locales/id/settings.json`
- `server/shared/types/provider-message.ts`
- `server/modules/providers/provider.registry.ts`
- `server/modules/providers/services/provider-capabilities.service.ts`
- `server/modules/providers/list/dsh/provider.ts`
- `server/modules/providers/tests/dsh-frontend.test.ts (new)`
- `server/modules/providers/tests/codebuddy-frontend.test.ts`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`

## ADR-007
该轴仍暗,理由:本任务只在前端 src/ 与既有 dsh 测试目录内把 DSH 加入闭合集合，未新增 server 包/目录或模块间依赖边；L_D/L_G 生成质量轴未采集（import-cycle 与 goal-exit 结构判据本分支已实跑全绿）。