---
id: codebuddy-approval-quick-exit
title: 显式 Ask 模式审批卡的运行中出口与计数展示：切到 Bypass 并继续 + 审批摘要（前端）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-approval-storm-observability
---
## Proposal

本任务只改 `src/` 下前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、provider 差异走 `PROVIDER_DESCRIPTORS`、共享定义按一处/多处落位与分组注释、测试放 owning module 的 `tests/`、不得在 hook/component 里塞业务规则与状态机、新增状态声明写明必要性、新镜像 wire 形状需 TypeSync 判据）。后端汇总读面由 `codebuddy-approval-storm-observability` 提供；本任务不改 `server/`。

### 现场读数

- `src/modules/chat-composer/composer/PermissionRequestsBanner.tsx:50` 读 `permissionContext.alwaysAllowMode`（`remember-entry` / `scope` / `none`），`:139-148` 对 `scope` 渲染 `Always allow`（发 `{allow:true, scope:'always'}`），`:151` 是 `Allow once`。`src/shared/constants.ts:524` codebuddy descriptor 为 `alwaysAllowMode:'scope'`。
- `codebuddy-permission-always-allow`（done）已把 `allow_always` 的会话级白名单测成 measured，但只对「同一工具」生效；一次多工具/多命令轮次仍会逐项弹卡（12-10 事故里 22 次 `Approval dialog shown`）。
- `src/modules/chat-composer/hooks/useChatComposerState.ts` 已有 `permissionMode`/`resolvePermissionModeForProvider`，`src/modules/chat-session/hooks/useChatProviderState.ts:654-662` 的 `selectPermissionMode` 把模式选择交给 composer；`codebuddy-mode-restore-guard` 会在恢复期用同一能力做一键切换，本条是**运行中**（卡片已出现）的出口。
- 当前卡片上没有「本轮还有多少待审批 / 已按什么原因结算」的任何读数，用户无法判断是卡风暴还是正常询问。

### 实现边界

1. 在 `PermissionRequestsBanner` 加一个由 descriptor 字段（而非 provider-id 分支）驱动的动作「切到 Bypass Permissions 并继续」：动作同时 ① 答掉当前匹配的 pending requests（沿用既有 `handlePermissionDecision`），② 经 `selectPermissionMode` 把 composer 模式切到该 provider 的 capability `defaultPermissionMode`（bypassPermissions），使下一轮不再弹卡；不得在组件里写 `provider === 'codebuddy'`。
2. 展示后端 `codebuddy-approval-storm-observability` 的汇总读数（pending/decided/`decidedBy` 分组），经 `src/shared/api`（`clientCore.ts` 的既有 `api.providers` 面）集中定义端点，不把路径散进组件；读数未知/未加载时保守隐藏，不伪造 0。
3. 若新增镜像 wire 形状，按 `src/shared/tests/wireContractTypeSync.test.ts` 的模式加读两侧的 TypeSync 判据；`Mirrors …` 注释不算判据。
4. 任何计数/刷新节奏属业务规则与状态机：放 React-free controller（`src/modules/<feature>/utils/` 的 `create<Feature>Controller(deps)` 工厂 + 注入 seam），hook 只做 `useSyncExternalStore` 绑定；不得在 oversized 组件里加 `useState`/`useRef` 簇，不手写 external store / LRU / Clock。
5. 新增状态声明紧挨写必要性注释；跨模块导入只经 `index.ts`。

<!-- dedup-ref -->
- 与 `codebuddy-permission-always-allow`（done）不同：那条把 `scope:'always'` 做成 provider-neutral 决策字段并测真实白名单；本条做卡片上的运行中出口与摘要展示，不改决策协议。
- 与 `codebuddy-approval-storm-observability`（后端）互补：那条产出汇总读数，本条消费；`depends_on` 串行。
- 与 `codebuddy-mode-restore-guard`（前端）不同：那条是会话恢复期的前置提示，本条是审批卡已出现时的出口。
- 与 `codebuddy-mode-mismatch-notice`（前端）不同：那条吃 `permission_mode` 帧做不一致告警。
- 机制 grep：按审批卡快捷出口 / 审批摘要在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] `npx vitest run src/modules/chat/tests/permissionPromptReplay.test.tsx`（或新增精确判据文件）exit 0：新臂渲染 `PermissionRequestsBanner` 且 `alwaysAllowMode='scope'`，点击「切到 Bypass Permissions 并继续」，断言 `handlePermissionDecision` 收到当前 `matchingRequestIds` 的合法决策，且 `selectPermissionMode` 被调用为 capability default `bypassPermissions`；`alwaysAllowMode='none'/'remember-entry'` 臂不渲染该动作。
- [ ] 摘要臂：mock `api.providers` 的汇总读数，断言卡片显示 pending/decided 与 `decidedBy` 分组；读数缺失/失败时不显示伪造数字、不抛错、不阻塞既有 Allow once / Always allow / Deny 动作。
- [ ] 回归：`permissionPromptReplay.test.tsx`、`sessionPermissionMode.test.tsx`、`agyPermissionModeNotice.test.tsx`、`composerClearInput.test.tsx` 全绿；`npm run typecheck` exit 0。
- [ ] 静态门：控制器/工厂臂证明业务规则不在 hook/component 内（可断言 controller 的纯函数读数）；`frontend-import-cycle-budget` 全绿；所有新增 import 为 `@/`、无新 `interface`、无 `provider ===? '...` 新增命中、共享定义注释与分组符齐全、新增状态声明带必要性注释。
- [ ] 若新增镜像 wire 形状：TypeSync 判据读两侧且任一侧改字段名即红；如实写明复用还是新增条目。
- [ ] 负控制：临时屏蔽 `selectPermissionMode` 调用，AC1 必须红；恢复后全绿并记录变异 diff。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：codebuddy resident 会话把模式切到 `default`（Ask），发一条会触发多次不同工具的 prompt，在真实审批卡上读到摘要数字，点「切到 Bypass Permissions 并继续」，确认当前工具真的执行、后续工具不再弹卡、CLI 日志里 `[tool-permission] ASK` 停止增长；截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 存在可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend standards 的「Verify the result」十一条；仅单测绿不算完成。

## Touches

- tasks/codebuddy-approval-quick-exit.md (self)
- src/modules/chat-composer/composer/PermissionRequestsBanner.tsx
- src/modules/chat-composer/utils/approvalsController.ts (new)
- src/modules/chat-session/context/PermissionContext.tsx (只读上下文接线：provider/sessionId/quickExitPermissionMode/selectPermissionMode)
- src/modules/chat/ChatInterface.tsx (仅接线 context value，不新增状态簇)
- src/shared/api/clientCore.ts (集中端点定义)
- src/shared/types.ts (镜像 wire 形状 barrel re-export)
- src/shared/types/providerApprovals.ts (new，镜像 wire 形状)
- src/shared/constants.ts (APPROVAL_DECISION_CHANNELS 展示顺序)
- src/shared/tests/wireContractTypeSync.test.ts (若新增镜像形状)
- src/modules/chat/tests/permissionPromptReplay.test.tsx (或新增精确判据文件)