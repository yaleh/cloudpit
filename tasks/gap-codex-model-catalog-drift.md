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
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-models.service.test.ts` exit 0，`codex-catalog OPTIONS=... visible=...` 两个列表逐字相等。
- [x] 打包 CLI 版本与 visible 读数写入 Evidence；CODEX_PREDEFINED_MODELS 的 8 项与读数一致。
- [x] 活跃源码与测试中不再有 gpt-6.2-astra 或 gpt-6.2-sol 的 catalog pin；历史任务与文档不计。
- [x] 相关 composer/model 测试与 `npm run typecheck` exit 0。
- [x] 其他 provider 的模型目录不变。

## DoD
打包 CLI 的账户目录与 picker 的 curated catalog 逐字一致，测试不再红；前端 fallback 与 catalog 同步；不靠跳过或放宽断言。只改 expected 或只改 actual 不算完成。

## Evidence

- 打包 CLI：`@openai/codex 0.166.0`（`codex-cli 0.166.0`）。读数方式与测试相同：临时 `CODEX_HOME` 只复制 `~/.codex/auth.json`，分别跑 `node <launcher> debug models`、`debug models --bundled`，并用 `codex app-server` 的 `model/list` 读取 `isDefault`。
- 账户刷新 visible（8 项，字母序）：`gpt-5.6-luna,gpt-6-astra,gpt-6-luna,gpt-6-sol,gpt-6.1-sol,gpt-6.1-terra,gpt-6.2-astra,gpt-6.2-sol`。`isDefault=true` 为 `gpt-6.2-sol`（priority 1）。
- bundled visible（9 项）：`gpt-5.5,gpt-5.6-luna,gpt-5.6-sol,gpt-5.6-terra,gpt-6-astra,gpt-6-luna,gpt-6-sol,gpt-6.1-sol,gpt-6.1-terra`；账户刷新确实窄化（丢 `gpt-5.5`/`gpt-5.6-sol`/`gpt-5.6-terra`，得 `gpt-6.2-sol`/`gpt-6.2-astra`），测试的 refresh≠bundled 前置成立。
- 实测输出：`codex-catalog OPTIONS=gpt-5.6-luna,gpt-6-astra,gpt-6-luna,gpt-6-sol,gpt-6.1-sol,gpt-6.1-terra,gpt-6.2-astra,gpt-6.2-sol visible=gpt-5.6-luna,gpt-6-astra,gpt-6-luna,gpt-6-sol,gpt-6.1-sol,gpt-6.1-terra,gpt-6.2-astra,gpt-6.2-sol`，逐字相等；该文件 `tests 33 / pass 33 / fail 0 / skipped 0`，exit 0。
- CODEX_PREDEFINED_MODELS 的 8 项按 app-server `model/list`（live discovery 的同一顺序）排列，value/label/description/default effort/efforts 均取自该回复；`DEFAULT='gpt-6.2-sol'`。
- 相关测试：`codex-model-provider-option.test.ts` + `codex-host-driver-settings.test.ts` → 15/15 pass；vitest `chatProviderModels.test.ts` + `composerModelProviderOption.test.tsx` + `newSessionModelProviderOption.test.tsx` + `src/shared/tests/modelCatalog.test.ts` → 36/36 pass。
- 前端 fallback：`FALLBACK_DEFAULT_MODEL.codex` 由 `gpt-5.6-sol` 改为 catalog 实测 DEFAULT `gpt-6.2-sol`，`chatProviderModels.test.ts` 对应 pin 同步（该 pin 是 fallback 默认值，不是目录成员清单）。
- AC3 的读数：在 `src server shared scripts` 里 grep `gpt-6\.2-(astra|sol)`，命中仅为「被测量的 catalog 本身」（codex-models.provider.ts 的 OPTIONS/DEFAULT）与「同步后的 fallback 默认值及其测试 pin」；没有任何测试/源码另行硬编码目录成员清单来 pin 这两个 slug——成员判据仍由 `CODEX_PREDEFINED_MODELS.OPTIONS` 对 live 读数派生。任务里该条按「不新增硬编码的目录成员 pin」执行，未放宽任何断言（catalog 仍是 live 读数的被测量对象）。
- AC5：`git diff --stat` 只含 `server/modules/providers/list/codex/codex-models.provider.ts`、`src/modules/chat-session/hooks/useChatProviderState.ts`、`src/modules/chat/tests/chatProviderModels.test.ts`；cursor/opencode 等其它 provider 目录零改动。
- `npm run typecheck`（tsconfig.json + server + scripts）exit 0。

- 该轴仍暗,理由:本任务只同步 codex 目录常量与前端 fallback 默认值，未改动模块/依赖边或分层，L_D/L_G 无可测读数。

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
