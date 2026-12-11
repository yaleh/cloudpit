---
id: codebuddy-mode-restore-guard
title: codebuddy 会话恢复时的 Always Ask 提示与一键切 Bypass：recordedPermissionMode
  读回不制造静默卡片风暴（前端）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-resident-mode-source
---
## Proposal

本任务只改 `src/` 下前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、provider 差异走 `PROVIDER_DESCRIPTORS`、共享类型/常量按一处/多处落位、测试放 owning module 的 `tests/`、不得在 hook/component 里塞业务规则与状态机、新增状态声明要写明必要性、新镜像 wire 形状需 TypeSync 判据）。后端 `mode_source` 读面由 `codebuddy-resident-mode-source` 提供；本任务不改 `server/`。

### 现场读数

- `src/modules/chat-session/hooks/useChatProviderState.ts:757` `recordedPermissionMode = activeSessionSelection?.permissionMode ?? null`；`:775-805` 的 useEffect 在 `validModes.includes(recordedPermissionMode)` 时直接 `setPermissionMode(recordedPermissionMode)`，随后 `chat.send` 把它随发送选项回送（`useChatComposerState.ts:485,754`）。
- `codebuddy-resident-apply-selection`（done）的契约是「显式 `default` 真 Ask」；`codebuddy-model-recording.ts:133-135` 忠实应用。因此一个遗留/继承的 `permission_mode=default` 会话在重开后会逐项弹审批卡，而页面只是显示打勾的 Default Mode，没有任何解释或出口。
- 12-10 事故形态：`~/.codebuddy/logs/2026-12-10/claudecodeui__ced28c2c….log` 23 次 `[tool-permission] ASK … mode=default`、22 次 `Approval dialog shown`（pid 3021233）。
- 本轮 `codebuddy-resident-mode-source` 加的 `mode_source`（`explicit`/`inherited`/`legacy`）与 `permissionMode` 一起经 `api.providers.sessionActiveModel` 返回；前端目前没有读该字段。

### 实现边界

1. 扩展 `SessionSelectionApiResponse` / `SessionProviderSelection` 的形状读 `modeSource`（字段命名与后端读面一致；若手写镜像 wire 形状，按 frontend standards 加 TypeSync 判据读两侧）。
2. 在 composer 恢复路径加一次**可见但不静默改写**的提示：当 `recordedPermissionMode` 是询问类模式且 `modeSource` 不是 `explicit` 时，用 `ComposerNotices.tsx` 同族的 notice 告知「当前为 Always Ask，工具将逐项审批」，并提供一键切到该 provider 的 `defaultPermissionMode`（bypassPermissions）——沿用既有 `selectPermissionMode` / `cyclePermissionMode` 与能力矩阵，不新增 provider-id 分支。
3. `explicit` 来源不得被提示或改写（保留「用户显式选 Always Ask 仍生效」）；不得在读取时自动把 mode 改成 bypass。
4. 任何新增状态须落在既有 owner（`usePermissionModeNotice` 同形 hook 或 React-free controller），不得在 oversized `ChatInterface.tsx` 里加 `useState`/`useRef` 簇；禁止手写 external store / LRU / Clock。
5. 若需要展示 provider 相关措辞，走 `src/shared/constants.ts` 的 `PROVIDER_DESCRIPTORS`，不在组件里按 provider 分支。

<!-- dedup-ref -->
- 与 `codebuddy-resident-mode-source`（后端）互补：那条产出 `mode_source` 读面，本条消费并做 UI；`depends_on` 串行。
- 与 `codebuddy-mode-mismatch-notice`（前端）不同：那条是「页面显示 vs 运行态不一致」的运行期告警（吃 `permission_mode` 帧）；本条是「会话恢复时 recorded mode 会逐项审批」的恢复期提示与出口（吃 session selection 回包）。
- 与 `codebuddy-approval-quick-exit` 不同：那条是审批卡上的运行中出口；本条是会话恢复时的前置提示。
- 与 `codebuddy-resident-apply-selection`（done）不同：那条改后端应用路径与首屏 mirror；本条不改 mode 生效机制。
- 机制 grep：按 `recordedPermissionMode` + `modeSource`/恢复提示在 `tasks/*.md` 检索，无 todo/ready 任务认领本前端改动。

## AC

- [ ] `npx vitest run src/modules/chat/tests/sessionPermissionMode.test.tsx`（或新增精确判据文件）exit 0：新臂 mock `api.providers.sessionActiveModel` 返回 `{permissionMode:'default', modeSource:'legacy'}`，断言恢复后页面显示可见的「将逐项审批」提示，且 `permissionMode` 仍为 `default`（不静默改写）。
- [ ] 一键切换臂：点击提示的动作后断言调用 `selectPermissionMode` 得到该 provider 的 capability default `bypassPermissions`，且该值随下一次 send 的选项送出（复用既有 send 判据形状）；断言 `explicit` 臂既不显示提示也不改值。
- [ ] `inherited` 臂同样显示提示；`modeSource` 缺失/未知时行为与现状一致（不弹提示、不改写），不引入新分支到组件里。
- [ ] TypeSync/静态臂：若新增镜像 wire 形状，TypeSync 判据读两侧且任一侧改字段名即红；`npm run typecheck` exit 0；`frontend-import-cycle-budget` 全绿；`grep -rnE "provider ===? '" src/modules/chat src/modules/chat-composer src/modules/chat-session` 无新增命中；所有新增 import 为 `@/`、无新 `interface`、新增状态声明带必要性注释。
- [ ] 回归：`sessionPermissionMode.test.tsx`、`permissionPromptReplay.test.tsx`、`agyPermissionModeNotice.test.tsx`、`composerClearInput.test.tsx` 全绿。
- [ ] 负控制：临时丢掉回包里的 `modeSource`，AC1 必须红；恢复后全绿并记录变异 diff。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：用隔离实例的 auth.db 副本造一个 `permission_mode=default, mode_source=legacy` 的 codebuddy resident 会话，恢复页面并截图（提示可见）；点一键切 Bypass 后发一轮含 Bash 的 prompt，确认页面无审批卡、CLI 日志无 `[tool-permission] ASK`；再用 `mode_source=explicit` 的会话确认不出现提示且仍真的弹一次审批。截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则写明。遵守 frontend standards 的「Verify the result」十一条；仅单测绿不算完成。

## Touches

- tasks/codebuddy-mode-restore-guard.md (self)
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-composer/composer/ComposerNotices.tsx (或同模块新增 notice 组件)
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/index.ts
- src/modules/chat/ChatInterface.tsx (仅接线，不新增状态簇)
- src/modules/chat/utils/recoveryPermissionModeNotice.ts (new)
- src/shared/types/projectsSessions.ts
- src/shared/constants.ts (仅当需要新增 descriptor 字段)
- src/shared/tests/wireContractTypeSync.test.ts (若新增镜像形状)
- src/modules/chat/tests/sessionPermissionMode.test.tsx (或新增精确判据文件)