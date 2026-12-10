---
id: codebuddy-provider-m4-frontend-capabilities
title: codebuddy provider M4：能力矩阵落表、descriptor/logo/i18n 与 false 能力的 UI 缺席
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-provider-m3-permission-bridge
goal_ac: AC-491
---
## Proposal
本任务把 proposal §6 的能力矩阵逐字落成 `ProviderCapabilities`，并把前端可选面接通：`PROVIDER_ORDER`、descriptor、provider logo、12 个语言包、权限模式 picker。core principle 是「能力表是承诺，不是描述」：每个 true 都要有实测支撑，每个没测的都要留在 false 并写明是 not-evaluated，不能因为「看起来应该支持」而置 true。

三个具体陷阱。其一，`supportsCustomModels` 必须 false，因为 `session/set_model` 对 `no-such-model-xyz` 也照回 `{"modelId":"no-such-model-xyz"}`——回显不是接受，这条如果不钉住，将来一定会有人把它当「支持自定义模型」的证据。其二，`supportsSessionForking` 必须 false，虽然 CLI 的 `-r <old> --fork-session --session-id <new>` 实测可用，但那是 per-run 能力，resident 主路径下 ACP 的 `session/fork` 回 -32601；把它写成 true 会向 UI 承诺一个 `IProvider.fork` 并不存在的能力。其三，`supportsFiles` 必须 false：图片 block 已通，但 `type:"resource"` 之类的文件 block 未测，不能因为图片能发就推断附件能传。

`supportsImages` 反而是 true，且是三档齐的 measured：initialize 的 promptCapabilities.image、17 个模型全部 _meta.supportsImages、以及真实图片轮跑通（描述出了 40×40 纯红色方块，图片加问色回 Red）。

## Plan
1. `provider-capabilities.service.ts` 新增 codebuddy 分支，逐字段照 §6 表写值，并为每个 true 加一行注释指向 proposal 的 measured 出处。
2. `src/shared/constants.ts`：`PROVIDER_ORDER` 加 codebuddy；descriptor 声明 7 个权限模式与默认 default；加 `codebuddyPermissions`（与 `agyPermissions` 同级同形）；MCP scope 与 transport 表按 user scope 填；provider 名映射加两侧。
3. `src/shared/ui/logos/providerLogos.ts` 加 codebuddy 标识，保留原比例与无障碍名称。
4. 12 个 locale 文件补齐 provider 显示名与权限模式标签，不留缺键。
5. 让 false 的能力在 UI 上真的不出现：模型库不显示添加自定义模型、附件入口不出现、分叉菜单项不出现。

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-frontend.test.ts` exit 0。
- [x] 断言 codebuddy 的 capabilities 对象与 proposal §6 表逐字段相等（用快照或逐字段断言，任一处 drift 即红）；特别包含 supportsCustomModels、supportsSessionForking、supportsFiles 三项为 false，supportsImages 为 true。
- [x] 权限模式 picker 能循环 7 个值且默认 default；把 plan 从枚举里删掉会让测试红。
- [x] `PROVIDER_ORDER` 含 codebuddy 且顺序稳定；descriptor 的显示名与 logo 键存在。
- [x] 12 个语言包全部含 codebuddy 的显示名与 7 个模式标签，缺任一键即红（按键名枚举断言，不靠肉眼）。
- [x] 断言 UI 在 supportsCustomModels 为 false 时不渲染添加自定义模型入口（用渲染断言或组件级测试），而不是只断言能力位。
- [x] `npm run typecheck` exit 0，`npm run lint` 对改动文件 exit 0。

## DoD
真实应用里能选中 codebuddy、能看到它的 7 个权限模式并切换、模型列表来自运行期目录、分叉与添加自定义模型的入口对 codebuddy 不存在；12 个语言包在切换语言后都不出现原始 key。能力表的每一格都能在 proposal §6 找到对应读数或明确的 not-evaluated 标注。仅「provider 能选中」不算达成。

## 验证记录
任务提交 `f3b269392`，在 worktree `codebuddy-provider-m4-frontend-capabilities` 上实测；以下命令均在该树执行。

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-frontend.test.ts` → exit 0，5/5 通过。
- AC2：测试 (a) 把 `providerCapabilitiesService.getProviderCapabilities('codebuddy')` 与手写的 §6 矩阵做 `deepEqual`（16 个字段含 residentFeatures 的 9 个 verb），并单列三条 false 与 `supportsImages:true` 的断言；任一字段 drift 即红。
- AC3：测试 (b) 断言 canonical 7 项枚举与 `default`，并断言默认值在枚举内、集合大小恰为 7；测试 (c) 同时枚举 `FALLBACK_PERMISSION_MODES.codebuddy`、`PermissionMode` union 与 `MODE_APPEARANCE` 的 7 个键。一次性变异：从 canonical 枚举删掉 `'plan'` → 同命令 2/5 红（(a)(b)），`git checkout --` 复原后 5/5 绿，工作树无残留。
- AC4：测试 (d) 断言 `PROVIDER_ORDER` 逐项等于 `['claude','codex','cursor','opencode','codebuddy','agy']`；descriptor 行含 `displayName:'CodeBuddy'`、`messageLabelKey:'messageTypes.codebuddy'`、`residentShellClosed:true`、`supportsCustomModels:false`；logo 表含 `codebuddy: CodebuddyLogo` 且组件文件存在。
- AC5：测试 (e) 逐个 JSON 解析 12 个 locale 的 `chat.json`，断言 `messageTypes.codebuddy === 'CodeBuddy'`、`providerSelection.readyPrompt.codebuddy` 为非空字符串、`codex.modes` 的 7 个键都是非空标签；缺键或空值即红。
- AC6：`npx vitest run src/shared/tests/codebuddy-descriptor.test.tsx` → exit 0，3/3。用例 (c) 用真实 `ModelLibraryPanel` 渲染：`initialProvider:'codebuddy'` 时 `queryByLabelText('Model ID') === null` 且 `queryByText('Add a custom model') === null`，同时运行时目录里的 `Hy4`/`GLM-5.4` 仍列出（非空面板）；同一 harness 的 claude 正对照渲染出表单，证明负断言非真空。
- AC7：`npm run typecheck`（tsconfig / server / scripts 三份）exit 0；对全部改动 `.ts/.tsx` 跑 `npx oxlint` exit 0（只有改动行之外的既有 warning）。
- 交叉判据：`modelCatalog.test.ts` 的 assistant 顺序钉由 5 项改为 6 项（codebuddy 在 agy 前，与 server registry 顺序一致）；四个 chat 测试夹具的 `providerModels` Record 补 `codebuddy` 空值；vitest 集合 30/30、server 集合 43/43 通过。
- UI 附件策略（Plan 5）：composer 现在从能力表派生 `'all' | 'images' | 'none'`。codebuddy 的 `supportsFiles:false, supportsImages:true` 得到 `'images'`：picker 只接受 `image/*`，拖入/粘贴的非图片附件被拒绝并显示原因；`'none'`（agy）隐藏附件入口。没有把「图片可发」当成「文件可传」的入口。分叉入口继续由 `supportsSessionForking:false` 关闭，自定义模型表单由 descriptor 关闭。
- 未测项保持 false：`supportsEffort`、`supportsMessageEditing`、`supportsFiles`，以及 residentFeatures 里的 `unattendedTurns/addressable/inputWhileBusy/cancelQueuedInput/backgroundTasks/authoritativeLeases/remoteControl` 全部 not-evaluated。

### 第二轮（suite-red 修复）实测
- `architecture-ratchet.test.ts`：上一轮 ChatComposer 1759→1769 的越线已消除——ChatComposer 保持 1759 行（条件包装不新增行）；附件策略推导抽到叶子模块 `src/shared/utils/attachmentPolicy.ts`，`useChatProviderState` / `useChatComposerState` / `ChatInterface` 只传递结果。剩下三处不可避免的增长按 AC-394 的 RECORDED CHANGE 格式写入 `architecture-ratchet.baseline.json` 的 note 与条目（useChatProviderState 1440→1447、useChatComposerState 1365→1367、ChatInterface 1783→1786），重跑 `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts` → 6/6 通过；merge develop 后复测仍 6/6。
- `inlineQuoteChip.test.tsx`：codebuddy 新增 4 个键（`messageTypes.codebuddy`、权限模式 `dontAsk`/`fullAccess`、`providerSelection.readyPrompt.codebuddy`）进入 en/zh-CN，按既定做法重测 key-set digests（EN `610f2ed9…1688`，ZH `b051acc0…8eae`）；`npx vitest run src/modules/chat/tests/inlineQuoteChip.test.tsx` → 5/5 通过（merge develop 后 digest 不变）。
- `model-gateway-end-to-end.test.ts`：判定为与本任务无关的既有 flake，未改。受控 A/B：把本任务的两个 server 文件临时回退到 develop 版本，同一 worktree 仍红；另起干净的 develop detached worktree 连续 3 次运行，其中 2 次红在同一条 (d) `forged options.env`（`request still reached the mock`）、1 次 5/5 绿；本树 standalone 为 4/5（仅 (d)），SDK 报 `[ede_diagnostic] result_type=user`。该文件不在 Touches，文件头也禁止放宽其中断言。
- 本轮复测：`npm run typecheck` 三分支 exit 0；`npx oxlint` 改动文件 exit 0（只有既有 warning）；`npx vitest run` 四个 chat 夹具 + `src/modules/chat-composer/tests` 共 71/71 通过；`npx tsx --test server/modules/providers/tests/codebuddy-frontend.test.ts` 5/5 通过。

## 架构轴（ADR-007）
该轴仍暗,理由:本任务只落能力表与前端表格/渲染门，未拆分包边界或新增跨模块依赖边，L_D/L_G 无 before/after 可比读数

## Touches
- tasks/codebuddy-provider-m4-frontend-capabilities.md
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts (new)
- server/shared/tests/architecture-ratchet.baseline.json
- src/shared/constants.ts
- src/shared/types/providerModels.ts
- src/shared/types/chatMessages.ts
- src/shared/settings/selectedProvider.ts
- src/shared/settings/userSettings.ts
- src/shared/utils/providerDisplay.ts
- src/shared/utils/attachmentPolicy.ts (new)
- src/shared/utils/index.ts
- src/shared/ui/logos/providerLogos.ts
- src/shared/ui/logos/CodebuddyLogo.tsx (new)
- src/shared/tests/codebuddy-descriptor.test.tsx (new)
- src/shared/tests/modelCatalog.test.ts
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx
- src/modules/chat-composer/hooks/attachments/useAttachmentState.ts
- src/modules/chat-composer/hooks/useChatComposerState.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/transcript/ProviderSelectionEmptyState.tsx
- src/modules/chat/tests/newSessionModelProviderOption.test.tsx
- src/modules/chat/tests/residentStatusBarClearsTranscript.test.tsx
- src/modules/chat/tests/workSegmentExpansionPersistence.test.tsx
- src/modules/chat/tests/workSegmentKeyStability.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
- src/modules/mcp/McpServers.tsx
- src/modules/provider-auth/hooks/useProviderAuthStatus.ts
- src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx
- src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx
- src/modules/settings/tabs/agents-settings/sections/content/AccountContent.tsx
- src/modules/settings/tabs/agents-settings/sections/content/ModelsContent.tsx
- src/modules/sidebar/utils/sidebarProjectFormatting.ts
- src/modules/skills/ProviderSkills.tsx
- src/modules/i18n/locales/de/chat.json
- src/modules/i18n/locales/en/chat.json
- src/modules/i18n/locales/es/chat.json
- src/modules/i18n/locales/fr/chat.json
- src/modules/i18n/locales/id/chat.json
- src/modules/i18n/locales/it/chat.json
- src/modules/i18n/locales/ja/chat.json
- src/modules/i18n/locales/ko/chat.json
- src/modules/i18n/locales/ru/chat.json
- src/modules/i18n/locales/tr/chat.json
- src/modules/i18n/locales/zh-CN/chat.json
- src/modules/i18n/locales/zh-TW/chat.json

## Blocker

（2026-12-10T08:25:16Z 的 exited-not-landed 记录：fan-in suite 红在 architecture-ratchet / inlineQuoteChip / model-gateway 三处。前两处已在本轮修复并复测通过；model-gateway 的 (d) 经受控 A/B 判定为 develop 也可复现的既有 flake，详见「第二轮（suite-red 修复）实测」。）
