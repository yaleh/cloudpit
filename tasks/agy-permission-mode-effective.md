---
id: agy-permission-mode-effective
title: agy resident 权限模式必须真正生效：移除/决定 --dangerously-skip-permissions，new/load
  与每轮应用 session/set_mode，Default 真正 Ask、Plan 真正 plan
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

现场读数：agy 会话 `ae4891a4-8063-45f3-b960-4bdbf82798c5` 的 composer 权限菜单显示 **Default Mode** 打勾（截图 `tmp/agy-review/agy-session-permission-menu.png`），session 行 `permission_mode=default`；但 resident 进程固定以 `agy acp --dangerously-skip-permissions` 启动（`server/modules/providers/list/agy/host/agy-resident-launch.ts:279`）。项目自己的 proposal 已实测：该 flag 下工具调用不再发 `session/request_permission`，只有默认（无 flag）才会发（`docs/proposals/agy-provider-integration.md:52,171`）。

同时，`dispatchTurn` 只应用模型，不读 `turn.options.permissionMode`（`server/modules/providers/list/agy/host/agy-host-driver.provider.ts:667-690`）；`setMode` 只存在于 live `reconfigure`（`:385-387`），而 composer 的权限模式选择不会调用 `reconfigure`。结果是：

- UI 显示 Default，运行态是 always-proceed；
- `Plan Mode` 选择不会让 agent 进入 plan；
- M3 的 `session/request_permission` 桥、Allow/Deny UI、`supportsPermissionRequests:true` 在 shipped resident 路径上不可达。

本任务采用与 codebuddy 相同的原则：**resident 默认 permissive，显式 `default` 仍然真的 Ask**。agy 的模式词表没有 `bypassPermissions`，最接近的是 `acceptEdits`（UI 描述：workspace 内命令自动执行）。因此推荐路径是：移除 `--dangerously-skip-permissions`，在 `session/new`/`load` 后与每轮 `dispatchTurn` 前按 `turn.options.permissionMode` 调 `session/set_mode`；`defaultPermissionMode` 改为 `acceptEdits`；显式 `default` 走 Ask，`plan` 走 Plan。若 owner 选择保留 bypass 姿态，则备选路径是：保留 flag、把 `default`/`acceptEdits` 从 picker 移除或标注无效，并把 `supportsPermissionRequests` 改成 false/limited；那条路径不需要本任务的 set_mode 实现，但必须让 UI 不再声称 Default/Plan 生效。

<!-- dedup-ref -->
- 与 `agy-provider-m3-permission-bridge`（done）不同：M3 建 allow/deny 映射与无人值守拒绝；本条让模式真正到达 ACP，否则桥不可达。
- 与 `codebuddy-resident-apply-selection` 同机制但不同 provider；codebuddy 的模式经 `session/set_mode` 应用，agy 复用同一原则。
- 与 `agy-cancel-timeout-serialization` / `agy-interrupted-tool-row` 不同：本条只做模式生效与启动姿态；取消与工具行终结另案。

## AC

- [ ] 启动事实：`agyResidentLaunchFacts()` 的 args 不再包含 `--dangerously-skip-permissions`（推荐路径），或若 owner 选择备选路径，则 capability 的 `permissionModes` 与 UI picker 不再展示 `default`/`acceptEdits`，且 `supportsPermissionRequests` 为 false/limited；两条路径必须二选一并在 Evidence 写清选择。
- [ ] 推荐路径下：`providerCapabilitiesService.getProviderCapabilities('agy').defaultPermissionMode === 'acceptEdits'`；前端 `FALLBACK_PERMISSION_MODES.agy` 的默认解析也是 `acceptEdits`；把默认改回 `default` 会让该测试红。
- [ ] `dispatchTurn` 在 `session/new`/`session/load` 之后、`session/prompt` 之前应用模式：`default` → `session/set_mode {modeId:'default'}`，`acceptEdits` → `'accept-edits'`，`plan` → `'plan'`；同一轮 `turn.options.permissionMode` 未变化时不得重复发送。测试用 fake agy 记录 `set_mode` 的调用顺序与值。
- [ ] 显式 `default` 臂：fake 在 default 模式下对 `run_command` 发 `session/request_permission`；客户端 allow 后命令真的执行（marker 落盘）；deny 后不执行且该轮正常结束。证明 Default 不再是 cosmetic。
- [ ] `acceptEdits` 臂：fake 在该模式下不发 `request_permission`，命令直接执行；`plan` 臂：命令不执行，回合仍 `end_turn`。三臂必须分别断言，不能只断言 `set_mode` 被调用。
- [ ] 中途切换臂：第一轮 `acceptEdits`、第二轮 `plan`（同一 resident 进程、无 MCP reconfigure）；断言第二轮 prompt 前发出 `set_mode plan`，第三轮切回 `default` 后发出 `set_mode default` 并出现一次审批。
- [ ] UI live 读数：driver 消费 `current_mode_update`（或 `config_option_update` 的 mode 当前值），`readSession()` 暴露 live mode；页面若显示值与 session 行不同，给出可见 warning，而不是静默显示旧值。测试覆盖 `current_mode_update` → UI warning。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-mode.test.ts server/modules/providers/tests/agy-permission-bridge.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exit 0；`npx playwright test e2e/agy-permission.spec.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：删掉 `dispatchTurn` 的 `set_mode` 应用，AC3/AC4/AC5 必须红；恢复后全绿。

## DoD

真实 agy 2.1x + 真实 app，按推荐路径跑三臂：

1. `default`：发一条会触发 Bash 的 prompt，页面必须出现一次 Allow/Deny，Allow 后命令真的执行，Deny 后不执行且该轮正常结束。
2. `acceptEdits`：同一会话切到 Accept Edits，再发一条 Bash，不出现审批卡且命令执行。
3. `plan`：切到 Plan Mode，再发一条会写文件的 prompt，命令不执行，回合正常结束。

三臂都必须通过 composer 切换、不调用 MCP `session_reconfigure`；日志里能看到对应的 `session/set_mode`，页面显示的模式与 live `current_mode_update` 一致。若 owner 选择保留 bypass 的备选路径，则 DoD 改为：页面不再显示 Default/Plan 为可选，`/cost` 或状态栏明确标注 resident 为 always-proceed，且 `supportsPermissionRequests` 为 false/limited；不得继续显示一个运行态没有的模式。把 ACP 帧、CLI 日志、页面截图贴进 Evidence。

## Touches

- tasks/agy-permission-mode-effective.md (self)
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/tests/sessionPermissionMode.test.tsx
- server/modules/providers/tests/agy-permission-mode.test.ts (new)
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/providers/tests/agy-profile-launch-restore.test.ts
- server/modules/providers/tests/agy-gateway-auth-contract.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- e2e/agy-permission.spec.ts
- scripts/suite-duration-baseline.tsv
