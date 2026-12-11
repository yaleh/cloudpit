---
id: codebuddy-capability-disclosure-ui
title: codebuddy 未支持能力的前端明示：能力矩阵驱动的 descriptor 措辞与缺席 UI（前端）
status: todo
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-not-evaluated-capabilities
---
## Proposal

本任务只改 `src/` 下前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、provider 差异一律走 `src/shared/constants.ts` 的 `PROVIDER_DESCRIPTORS`、共享定义按一处/多处落位与分组注释、测试放 owning module 的 `tests/`、不得在 hook/component 里塞业务规则与状态机、新增状态声明写明必要性、镜像 wire 形状需 TypeSync 判据）。能力表的后端读数由 `codebuddy-not-evaluated-capabilities` 提供；本任务不改 `server/`。

### 现场读数

- `src/shared/constants.ts:400` 已有 `alwaysAllowMode` 等 descriptor 字段；codebuddy 行 `:515-525` 写 `modelConfigKind:'none'`、`supportsCustomModels:false`、`showsUpstreamProviderRegistry:false`、`alwaysAllowMode:'scope'`。
- `src/modules/chat/ChatInterface.tsx:1514` 附近按 `supportsMessageEditing` 决定是否传 `onEditMessage`；`provider-capabilities.service.ts:330-392` 的 `supportsFiles:false`/`supportsEffort:false`/`supportsSessionForking:false`/`supportsCustomModels:false` 经 `GET /api/providers/capabilities` 下发，前端据此隐藏入口。
- 现状是「能力不支持 ⇒ 入口直接消失」：用户看到的是少一块 UI，而不是「此项该 provider 不支持」；对 `supportsSessionForking`（ACP `session/fork` → `-32601`）这类协议长期不支持的能力，隐藏会让人反复找入口，也不会知道原因。`codebuddy-provider-m4-frontend-capabilities`（done）落的是「false 能力的 UI 缺席」，本条是其后的明示层，不改后端能力值。

### 实现边界

1. 在 `PROVIDER_DESCRIPTORS` 加**数据驱动**的措辞/缺席说明字段（例如 `unsupportedCapabilityNotes`，按 capability 键索引），写清 codebuddy 各项 false 的原因；组件只读 descriptor 表，不得出现 `provider === 'codebuddy'` 或 `switch (provider)`。
2. 对至少一个长期不支持的能力（优先 `supportsSessionForking`，其次 `supportsCustomModels`）在会话菜单/设置里给出可见的「此 provider 不支持」说明或禁用态标签，而不是纯隐藏；入口仍不得可点击执行（保留 false 能力的 UI 缺席语义）。
3. 若该说明要显示后端能力矩阵的实时值，经 `src/shared/api`（`clientCore.ts`）集中定义端点；新增镜像 wire 形状按 `src/shared/tests/wireContractTypeSync.test.ts` 的模式加读两侧的 TypeSync 判据。
4. 任何状态/刷新节奏属业务规则，放 React-free controller 或既有 owner；不得在 oversized `ChatInterface.tsx` 加 `useState`/`useRef` 簇，不手写 external store / LRU / Clock；新增状态声明带必要性注释。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：M4 落能力矩阵、descriptor/logo/i18n 与 false 能力的 UI 缺席；本条只在 descriptor 上补「不支持的明示措辞」，不翻能力值、不改后端。
- 与 `codebuddy-not-evaluated-capabilities`（后端）互补：那条产出 measured/false 的读数，本条消费其结论做 UI 明示；`depends_on` 串行。
- 与 `codebuddy-mode-restore-guard` / `codebuddy-approval-quick-exit` 不同：那两条是权限模式的恢复期/运行期动作，本条是能力不支持的静态明示。
- 机制 grep：按 descriptor 不支持措辞 / 能力明示在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts`（或新增精确 descriptor 判据文件）exit 0：新臂断言 `PROVIDER_DESCRIPTORS.codebuddy` 的明示字段存在且与能力矩阵的 false 项一一对应；把 descriptor 字段删掉或改错措辞即红。
- [ ] 组件臂（`src/modules/chat/tests/` 或 `src/modules/settings/tests/` 的精确判据文件）exit 0：对 `supportsSessionForking:false` 的 provider 渲染出可见的不支持说明/禁用标签，且不存在可触发 fork 的可点元素；对 `true` 的 provider 不渲染该说明（不得回归 claude/codex）。
- [ ] 静态门：`grep -rnE "provider ===? '" src/modules/chat src/modules/settings src/modules/chat-composer` 无新增命中；所有新增 import 为 `@/`、无新 `interface`、共享常量有注释与分组符、新增状态声明带必要性注释；`frontend-import-cycle-budget` 全绿；`npm run typecheck` exit 0。
- [ ] 若新增镜像 wire 形状：TypeSync 判据读两侧且任一侧改字段名即红；如实写明复用还是新增条目。
- [ ] 回归：`agyProviderDescriptor.test.ts`、`i18nMcpSettingsCompleteness.test.ts`、`sessionPermissionMode.test.tsx`、`codebuddyEditResend.test.tsx` 全绿。
- [ ] 负控制：临时去掉 descriptor 字段的读取，AC1/AC2 必须红；恢复后全绿并记录变异 diff。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：打开 codebuddy 会话的设置/会话菜单，截图证明不支持的能力有可读说明而不是神秘消失；再打开一个 claude 会话确认该说明不出现、入口照旧可用。截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend standards 的「Verify the result」十一条；仅单测绿不算完成。

## Touches

- tasks/codebuddy-capability-disclosure-ui.md (self)
- src/shared/constants.ts
- src/modules/chat/ChatInterface.tsx (仅接线，不新增状态簇)
- src/modules/settings/ui/UnsupportedCapabilityNote.tsx (new — 会话菜单/设置内展示「此 provider 不支持」说明的具名组件)
- src/shared/api/clientCore.ts (仅当需要读实时能力值)
- src/shared/tests/wireContractTypeSync.test.ts (若新增镜像形状)
- src/shared/tests/agyProviderDescriptor.test.ts (或新增精确判据文件)
- src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx (new — 组件臂精确判据文件)