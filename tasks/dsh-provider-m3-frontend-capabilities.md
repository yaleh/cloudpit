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
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-frontend.test.ts` exits 0 and verifies capability-driven visibility, descriptor/logo identity, MCP table behavior, model and effort picker behavior, and complete DSH translations across 12 locales.
- [ ] The same test verifies unsupported UI capabilities and actions are absent from rendered controls and action surfaces.
- [ ] `npm run typecheck` exits 0.
- [ ] `npm run lint` exits 0; existing provider tests and registered ratchets pass without invented pin paths or weakened baselines.

## DoD
The actual application renders the DSH provider consistently from its declared capabilities, with unsupported controls absent and model/effort choices sourced from the provider contract. All 12 locales contain the new strings, typecheck and lint pass, and existing provider pins and named repository ratchets are updated only to reflect measured structural changes.

## Touches
- `tasks/dsh-provider-m3-frontend-capabilities.md`
- `src/shared/types/providerModels.ts`
- `src/shared/constants.ts`
- `src/shared/ui/logos/providerLogos.ts`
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
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`