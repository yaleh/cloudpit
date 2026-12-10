---
id: codebuddy-resident-apply-selection
title: codebuddy resident 启动/每轮应用 model 与 permission mode（修复 bypass 被忽略、模型选择不生效）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

现场读数（2026-12-10，本机 :3001，会话 `cb4cc44a-3600-4719-b042-419b3ab5536f`）：sessions 行 `permission_mode=bypassPermissions`、`model=hy4std`，页面权限菜单 Bypass Permissions 打勾；但 CodeBuddy CLI 日志 `[tool-permission] ASK … mode=default` 共 23 次、`Approval dialog shown` 22 次。transcript 的 29 条 `function_call` 全部 `requestModelId=hy4flash-free`，CLI 日志写明 `agent='cli' has no explicit model (auto); resolved to default-marked='hy4flash-free'`。即 UI/DB 与 ACP 运行态不一致。

机制：`defaultResidentLaunchOptions()`（`server/modules/providers/services/resident-launch-options.service.ts:34-47`）组装了 `model`/`effort`/`permissionMode`，但 `CodebuddyHostDriver.startResidentSession()`（`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:326-339`）只取 `cwd` 并保存 `this.driverLaunch`；`ensureProviderSession()`（同文件 `:660-671`）也只取 `cwd`；`session/new`/`session/load`（`:684-688`、`:711-714`）不带 model/mode；`session/prompt`（`:563-566`）只发 text。`reconfigure()` 虽有 `session/set_model`/`session/set_mode`（`:260-270`），但 composer 的模型/权限模式选择不会调用它，只有 MCP `session_reconfigure` 路径会调。

本任务把选择应用起来：resident 默认 `bypassPermissions`（与 Claude/Codex/agy 的 resident 姿态一致，证据：`claude/lifecycle/resident-process.types.ts:181`、`codex/host/codex-host-driver.contract.ts:169`、`agy/host/agy-resident-launch.ts:279`），但用户显式选 `default`（Always Ask）必须仍然生效。`session/set_mode` 是权威入口（白名单校验并回 `current_mode_update`）；`session/set_model` 不校验，必须只把 advertised 列表内的 id 交出去，unadvertised 时回退并写 `model_fallback`。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m6-model-catalog`（done）不同：M6 只把 `session/new`/`load` 的目录记录到 model facet；本条把记录到的选择真正应用到 ACP 会话。
- 与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：M4 只落能力矩阵与 picker；本条改 resident 的生效路径与默认姿态。
- 与 `codebuddy-reject-settles-tool-row` 不同：本条只做 model/mode 应用；拒绝行的终结由那条负责。

## AC

- [ ] fake ACP（`server/modules/providers/tests/fixtures/fake-codebuddy.mjs`）的 `session/new` 公布 `models.availableModels=[hy4std,glm-5.4]`、`currentModelId=hy4std`、`modes.availableModes=[default,bypassPermissions]`、`currentModeId=default`；`turn.options` 为 `{model:'glm-5.4',permissionMode:'bypassPermissions'}`。断言 `session/set_model {modelId:'glm-5.4'}` 与 `session/set_mode {modeId:'bypassPermissions'}` 都在 `session/prompt` 之前发出，且该轮没有 `session/request_permission`（fake 只在 default 模式发 ask）。
- [ ] 显式 `default` 臂：第二轮 `turn.options.permissionMode='default'`，断言 `session/set_mode {modeId:'default'}` 在 prompt 前发出，fake 发出一次 `session/request_permission`，测试客户端 allow 后工具真的执行（marker 落盘）；证明“显式 Ask”没有被默认 bypass 吃掉。
- [ ] 能力默认臂：`providerCapabilitiesService.getProviderCapabilities('codebuddy').defaultPermissionMode === 'bypassPermissions'`，前端 `FALLBACK_PERMISSION_MODES.codebuddy` 的默认解析也是 `bypassPermissions`；把能力值改回 `default` 会让该测试红。
- [ ] 模型回退臂：advertised 只有 `[hy4std]`，`turn.options.model='removed-model'`；断言对 `removed-model` 的 `session/set_model` 调用次数为 0，writer 上恰有一条 `kind:'status', status:'model_fallback'` 携带 requested/resolved，`session/prompt` 仍执行，`readSession().modelId === 'hy4std'`。
- [ ] 模型变更臂：第一轮 requested `hy4std` 只发一次 `set_model`；第二轮 requested `glm-5.4`（advertised）发一次 `set_model glm-5.4`；第三轮同值不再发。断言 set_model 次数与值表驱动，而不是只看“有调用”。
- [ ] `session/load` 臂：绑定已有 provider session id，fake 的 `session/load` 返回 modes/models；断言 load 之后、prompt 之前仍应用 `set_mode`/`set_model`，且历史回放边界不被当成新输出。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` exit 0；兄弟 `codebuddy-resident-acp` / `codebuddy-model-catalog` / `codebuddy-frontend` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：临时删掉 `applyTurnSelection` 的调用，AC1 必须因缺少 set_mode/set_model 而红；恢复后全绿，记录变异 diff。

## DoD

真实 codebuddy 2.190.0（本机已登录）跑一遍，不得只用 fake：建/恢复一个 `permission_mode=bypassPermissions`、`model=hy4std` 的 codebuddy resident 会话，发一轮含 Bash 的 prompt；读 CLI 日志，该会话不再出现 `[tool-permission] ASK tool=Bash mode=default`，页面不出现审批卡，transcript 的 `providerData.requestModelId` 是 `hy4std`（或至少有一条可见的 `model_fallback`，不能静默跑成 `hy4flash-free`）。随后把模式切到 `default` 再发一轮，必须恰好出现一次审批；把模型切到另一个 advertised id，再发一轮，transcript 的 requestModelId 随之改变。把原始日志行、transcript 行、页面截图贴进 Evidence。仅 fake 绿不算达成。

## Touches

- tasks/codebuddy-resident-apply-selection.md (self)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/tests/sessionPermissionMode.test.tsx
- server/modules/providers/tests/codebuddy-resident-selection.test.ts (new)
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
