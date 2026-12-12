---
id: codebuddy-mode-mismatch-notice
title: codebuddy 权限模式不一致告警前端判据：status:'permission_mode' 帧 →
  ComposerPermissionModeNotice（前端）
status: done
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-live-mode-readback
---
## Proposal

本任务只改 `src/` 下的前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、provider 差异走 `PROVIDER_DESCRIPTORS`、共享定义按一处/多处落位与分组注释、测试放 owning module 的 `tests/`、不得在 hook/component 里塞业务规则与状态机、新镜像 wire 形状需 TypeSync 判据）。后端帧由 `codebuddy-live-mode-readback` 产出，本任务不改 `server/`。

### 现场读数

- `src/modules/chat-session/hooks/useChatRealtimeHandlers.ts:707-720` 已能读 `status:'permission_mode'` 帧并调 `onPermissionModeLive`，形状 `{provider, sessionId, permissionMode, modeId}`，**本身不按 provider 分支**。
- `src/modules/chat/hooks/useComposerControlNotices.ts:13-59` 的 `usePermissionModeNotice` 对比 `displayedMode` 与 live mode，不一致时置 `{displayedMode, liveMode}`；`src/modules/chat/ChatInterface.tsx:526-533` 与 `:1663` 把 notice 传给 `ChatComposer` → `ComposerPermissionModeNotice`（`src/modules/chat-composer/composer/ComposerNotices.tsx:95-113`，用 `composer.permissionModeMismatch` 文案）。
- 现有前端判据只有 `src/modules/chat/tests/agyPermissionModeNotice.test.tsx`（agy 专用）。因为 codebuddy 后端从不发该帧，`ComposerPermissionModeNotice` 对 codebuddy 实际永不触发；后端补齐后，缺一条 codebuddy 的端到端判据与 wire 形状守卫。

### 实现边界

1. 新增前端判据，用真实 `useChatRealtimeHandlers` 读一条 `provider:'codebuddy'` 的 `permission_mode` 帧，断言 `usePermissionModeNotice` 在 displayed/live 不一致时产出 notice、一致时清空、切换 viewed session 时重置；断言真实 `ComposerPermissionModeNotice` 绘出解释文字；帧本身不得进 transcript。
2. 若需要展示 provider 相关措辞，走 `src/shared/constants.ts` 的 `PROVIDER_DESCRIPTORS` 新增/复用字段，不得写 `provider === 'codebuddy'` 分支。
3. 帧形状是后端 `create*PermissionModeFrame` 与前端 handler 之间的手工镜像：按 frontend standards 用 `src/shared/tests/wireContractTypeSync.test.ts` 的模式加/扩一条读两侧的 TypeSync 判据（或明确复用已有条目），`Mirrors …` 注释不算判据。
4. 不得在 `ChatInterface`（已是 oversized component）新增 `useState`/`useRef` 簇；新增状态声明必须写明必要性注释。

<!-- dedup-ref -->
- 与 `agyPermissionModeNotice.test.tsx` 及其立案任务同型但不同 provider/判据文件；本条补 codebuddy。
- 与 `codebuddy-live-mode-readback`（后端）互补：那条生产帧，本条消费帧并做 UI 验证；两者 `depends_on` 串行。
- 与 `codebuddy-resident-apply-selection`（done）不同：那条改后端应用路径与首屏 mirror，不含前端不一致告警判据。
- 机制 grep：按 `permission_mode` 帧 + `ComposerPermissionModeNotice` 在 `tasks/*.md` 检索，无 todo/ready 任务认领本前端判据。

## AC

- [x] `npx vitest run src/modules/chat/tests/codebuddyPermissionModeNotice.test.tsx`（新文件或既有精确文件）exit 0：不一致臂（displayed `bypassPermissions`、live `default`）断言 `usePermissionModeNotice` 产 notice 且真实 `ComposerPermissionModeNotice` 含 `composer.permissionModeMismatch` 渲染；一致臂断言 notice 被清空；换 session 臂断言重置。
- [x] 同判据臂：真实 `useChatRealtimeHandlers` 收到 `status:'permission_mode', provider:'codebuddy'` 帧后调用 `onPermissionModeLive` 且 `modeId` 原样传递；该帧不得追加到 transcript（对照既有 agy 臂的断言形状）。
- [x] TypeSync 臂：`src/shared/tests/wireContractTypeSync.test.ts`（或其泛化读数的扩展）能读到后端帧字面量/字段集与前端 handler 读取字段两侧，任一侧改字段名即红；如实写明复用还是新增条目。
- [x] 回归：`agyPermissionModeNotice.test.tsx`、`sessionPermissionMode.test.tsx`、`permissionPromptReplay.test.tsx` 全绿；`npm run typecheck` exit 0。
- [x] 静态门：`frontend-import-cycle-budget` 全绿；`grep -rnE "provider ===? '" src/modules/chat src/modules/chat-composer src/modules/chat-session` 无新增命中；新增 `@/` 导入合规、无新 `interface`、共享定义注释与分组符齐全。

## DoD

真实运行的页面上亲手走一遍（AGENTS.md UI 验证条款）：在 codebuddy resident 会话里用权限模式 picker 由 `bypassPermissions` 切到 `default` 再切回，并人为制造一次页面显示与运行态不一致（可由后端任务的不一致臂驱动），确认 `ComposerPermissionModeNotice` 出现解释文字、一致后自动消失；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 存在可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend standards 的「Verify the result」十一条，跑窄测试后按环境跑 `npm run test:client` / `npm run build:client` / `npm run typecheck` / `npm run lint`。仅单测绿不算完成。

## Evidence

- AC1/AC2（`npx vitest run src/modules/chat/tests/codebuddyPermissionModeNotice.test.tsx`）：2/2 通过。不一致臂读出 `{permissionMode:'default', modeId:'codebuddy-acp-mode-default'}`（modeId 原样、非由 permissionMode 派生），`usePermissionModeNotice` 产 `{displayedMode:'bypassPermissions', liveMode:'default'}`，真实 `ComposerPermissionModeNotice` 画出 `This page shows "bypassPermissions" but the running session is in "default" mode.`；一致臂 notice 清空为 null；换 session 臂 reset 且旧 session 帧被忽略；两臂 `appendRealtime` 调用数均为 0（控制帧不进 transcript）。
- AC3（`wireContractTypeSync.test.ts`）：8/8 通过，新增 `(c4)` 条目（非复用）。读后端 `createCodebuddyPermissionModeFrame` 的 `createNormalizedMessage` 字段集 `{kind,modeId,permissionMode,provider,sessionId,status}` 与前端 handler 该分支消费的 `{modeId,permissionMode,sessionId,status}`，并做双侧改名 false-form（server `permissionMode→appMode`、client `msg.permissionMode→msg.appMode`）各自判红。
- AC4 回归：`agyPermissionModeNotice.test.tsx`(1)、`sessionPermissionMode.test.tsx`(9)、`permissionPromptReplay.test.tsx`(10) 全绿；`npm run typecheck`（client+server+scripts 三个 tsconfig）exit 0；改动文件 `npx oxlint` exit 0。
- AC5 静态门：`server/shared/tests/frontend-import-cycle-budget.test.ts` 15/15 通过；`grep -rnE "provider ===? '" src/modules/chat src/modules/chat-composer src/modules/chat-session` 命中均为既有文件，新增测试文件 0 命中；新增文件只用 `type`，全部 `@/` 导入。
- UI（部分，真实浏览器 / 真实组件，非 resident 会话）：用 gitignored 的 `tmp/permission-notice-harness/` 在 vite dev + Playwright(chromium) 中挂载**真实** `useChatRealtimeHandlers` + `usePermissionModeNotice` + `ComposerPermissionModeNotice`（socket 用按钮注入的 stub `subscribe`）。截图 `tmp/permission-notice-harness/codebuddy-permission-mode-mismatch.png` 显示解释文字与 `data-displayed-mode=bypassPermissions`/`data-live-mode=default`；`codebuddy-permission-mode-agree.png` 为一致后 `no notice`；console errors 0。**边界（如实写明）**：未在真实 codebuddy resident 会话里用 picker 切模式制造不一致（需要正在运行的 codebuddy resident runtime 发帧），`scripts/scenarios/` 亦无 permission-mode 场景；因此 resident-session DoD 腿未完成，仅以真实浏览器组件渲染 + AC 集成测试覆盖 wiring，未 overclaim。

- 交叉引用（2026-12-12）：本任务 DoD 的 resident-session 腿标为「部分」，但同一真实 app 行为已由 `codebuddy-live-mode-readback` 的隔离实例真实探针覆盖——C 臂在真实页面渲染 `[data-testid=permission-mode-notice]`（`displayedMode=default` / `liveMode=bypassPermissions`），证据 `docs/evidence/codebuddy-live-mode-readback/04-live-reading-mismatch-notice.png`；C2 臂读数一致后通知消失，证据 `docs/evidence/codebuddy-live-mode-readback/05-notice-cleared.png`。该探针使用真实 codebuddy 2.190.0 + 真实 resident 会话。

### Dark axis (ADR-007)

- L_G frontend-import-cycle-budget: srcFiles=868 srcEdges=2632 fileTreeSccs=3 (pinned, unchanged); srcSharedFiles=119 srcSharedEdges=204 sccs=0 — 新测试文件未引入新环。

## Touches

- tasks/codebuddy-mode-mismatch-notice.md (self)
- src/modules/chat/tests/codebuddyPermissionModeNotice.test.tsx (new；若发现既有精确判据文件则改其 Touches)
- src/shared/tests/wireContractTypeSync.test.ts (或既有 TypeSync 条目)
- src/shared/constants.ts (仅当需要新增 descriptor 字段时)