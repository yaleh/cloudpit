---
id: gap-codex-model-catalog-drift
title: Codex curated 模型目录与打包 CLI 账户目录漂移：重测并对齐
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
provider-models.service.test.ts:670 当前红：CODEX_PREDEFINED_MODELS 与打包 CLI 0.166.0 的账户可见目录不一致。actual 含 gpt-5.6-sol、gpt-5.6-terra 与 gpt-6.1-terra，expected 仍含 gpt-6.2-astra、gpt-6.2-sol。该红在 develop 主检出可复现，不是 agy 改动引入。本任务重新测量打包 CLI 的 visible 列表并让 curated catalog 与之相等。

## Plan
1. 用测试同款方式（复制 auth.json 到临时 CODEX_HOME）跑打包 @openai/codex 的 debug models 与 --bundled，记录 visible 与 version。
2. 以 visible 8 项更新 CODEX_PREDEFINED_MODELS 的 value、label、description、effort 与 default。
3. 同步所有 pin 该 catalog 的测试与前端 fallback；用字面量 grep 找 gpt-6.2-astra、gpt-6.2-sol 与旧 DEFAULT。
4. 单跑 provider-models.service.test.ts 与相关 composer/model 测试。
5. 跑 typecheck 与 architecture-ratchet（若 fallback 行数变化）。

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-models.service.test.ts` exit 0，`codex-catalog OPTIONS=... visible=...` 两个列表逐字相等。
- [ ] 打包 CLI 版本与 visible 读数写入 Evidence；CODEX_PREDEFINED_MODELS 的 8 项与读数一致。
- [ ] 活跃源码与测试中不再有 gpt-6.2-astra 或 gpt-6.2-sol 的 catalog pin；历史任务与文档不计。
- [ ] 相关 composer/model 测试与 `npm run typecheck` exit 0。
- [ ] 其他 provider 的模型目录不变。

## DoD
打包 CLI 的账户目录与 picker 的 curated catalog 逐字一致，测试不再红；前端 fallback 与 catalog 同步；不靠跳过或放宽断言。只改 expected 或只改 actual 不算完成。

## Touches
- tasks/gap-codex-model-catalog-drift.md
- server/modules/providers/list/codex/codex-models.provider.ts
- server/modules/providers/tests/provider-models.service.test.ts
- server/modules/providers/tests/codex-model-provider-option.test.ts
- server/modules/providers/tests/codex-host-driver-settings.test.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/tests/chatProviderModels.test.ts
- src/modules/chat/tests/composerModelProviderOption.test.tsx
- src/modules/chat/tests/newSessionModelProviderOption.test.tsx
- src/shared/tests/modelCatalog.test.ts