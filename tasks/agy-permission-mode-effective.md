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

- [x] 启动事实：`agyResidentLaunchFacts()` 的 args 不再包含 `--dangerously-skip-permissions`（推荐路径），或若 owner 选择备选路径，则 capability 的 `permissionModes` 与 UI picker 不再展示 `default`/`acceptEdits`，且 `supportsPermissionRequests` 为 false/limited；两条路径必须二选一并在 Evidence 写清选择。
- [x] 推荐路径下：`providerCapabilitiesService.getProviderCapabilities('agy').defaultPermissionMode === 'acceptEdits'`；前端 `FALLBACK_PERMISSION_MODES.agy` 的默认解析也是 `acceptEdits`；把默认改回 `default` 会让该测试红。
- [x] `dispatchTurn` 在 `session/new`/`session/load` 之后、`session/prompt` 之前应用模式：`default` → `session/set_mode {modeId:'default'}`，`acceptEdits` → `'accept-edits'`，`plan` → `'plan'`；同一轮 `turn.options.permissionMode` 未变化时不得重复发送。测试用 fake agy 记录 `set_mode` 的调用顺序与值。
- [x] 显式 `default` 臂：fake 在 default 模式下对 `run_command` 发 `session/request_permission`；客户端 allow 后命令真的执行（marker 落盘）；deny 后不执行且该轮正常结束。证明 Default 不再是 cosmetic。
- [x] `acceptEdits` 臂：fake 在该模式下不发 `request_permission`，命令直接执行；`plan` 臂：命令不执行，回合仍 `end_turn`。三臂必须分别断言，不能只断言 `set_mode` 被调用。
- [x] 中途切换臂：第一轮 `acceptEdits`、第二轮 `plan`（同一 resident 进程、无 MCP reconfigure）；断言第二轮 prompt 前发出 `set_mode plan`，第三轮切回 `default` 后发出 `set_mode default` 并出现一次审批。
- [x] UI live 读数：driver 消费 `current_mode_update`（或 `config_option_update` 的 mode 当前值），`readSession()` 暴露 live mode；页面若显示值与 session 行不同，给出可见 warning，而不是静默显示旧值。测试覆盖 `current_mode_update` → UI warning。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-mode.test.ts server/modules/providers/tests/agy-permission-bridge.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exit 0；`npx playwright test e2e/agy-permission.spec.ts` exit 0；`architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：删掉 `dispatchTurn` 的 `set_mode` 应用，AC3/AC4/AC5 必须红；恢复后全绿。

## DoD

真实 agy 2.1x + 真实 app，按推荐路径跑三臂：

1. `default`：发一条会触发 Bash 的 prompt，页面必须出现一次 Allow/Deny，Allow 后命令真的执行，Deny 后不执行且该轮正常结束。
2. `acceptEdits`：同一会话切到 Accept Edits，再发一条 Bash，不出现审批卡且命令执行。
3. `plan`：切到 Plan Mode，再发一条会写文件的 prompt，命令不执行，回合正常结束。

三臂都必须通过 composer 切换、不调用 MCP `session_reconfigure`；日志里能看到对应的 `session/set_mode`，页面显示的模式与 live `current_mode_update` 一致。若 owner 选择保留 bypass 的备选路径，则 DoD 改为：页面不再显示 Default/Plan 为可选，`/cost` 或状态栏明确标注 resident 为 always-proceed，且 `supportsPermissionRequests` 为 false/limited；不得继续显示一个运行态没有的模式。把 ACP 帧、CLI 日志、页面截图贴进 Evidence。

## Evidence

**路径选择：推荐路径。** 移除 `--dangerously-skip-permissions`（launch args 现在是裸 `['acp']`），resident 默认模式改为 `acceptEdits`，每轮在 `session/new|load` 之后、`session/prompt` 之前按 `turn.options.permissionMode` 发 `session/set_mode`（同值不重发），显式 `default` 真正 Ask。备选路径未采用。

实现落点：
- `agy-resident-launch.ts`：args 去 flag；`agyResidentModeId`（app→ACP）与新增 `agyPermissionModeFromId`（ACP→app）。
- `agy-turn-settings.ts`（新）：`applyAgyTurnMode` / `applyAgyTurnModeForTurn` / `applyAgyTurnModel`，从 driver 抽出以守住 oversize 基线；set_mode 失败时发 `AGY_MODE_SET_FAILED` + terminal complete，绝不带着旧模式继续 prompt。
- `agy-host-driver.provider.ts`：`dispatchTurn` 调用模式步骤；`reconfigure` 复用同一去重；`onUpdate` 消费 `current_mode_update` / `config_option_update` 并更新 `readSession()` 的 live `modeId`/`permissionMode`，有在飞 writer 时转发 `status:'permission_mode'`。
- `provider-capabilities.service.ts`：`defaultPermissionMode: 'acceptEdits'`，`permissionModes` 改为默认项在前 `['acceptEdits','default','plan']`（与前端 FALLBACK 镜像同序）；前端 `FALLBACK_PERMISSION_MODES.agy = ['acceptEdits','default','plan']`。兄弟钉 `agy-capability-and-login.test.ts` 同步更新（原钉 `default`/原序）。
- `useChatRealtimeHandlers` → `useComposerControlNotices` → `ComposerPermissionModeNotice`：页面显示模式与 live 模式不一致时给出可关闭的 warning（`data-testid="permission-mode-notice"`），一致时清除。

**AC1/AC2 读数**（`agy-permission-mode.test.ts`）：
`[agy-mode] launch=acp default=acceptEdits`；args 断言不含 flag；`permissionModes=['acceptEdits','default','plan']`、`supportsPermissionRequests=true`；`readAgyAcpCurrentMode` 对 `current_mode_update`/`config_option_update` 均取值、对 `usage_update` 取 null。前端 `sessionPermissionMode.test.tsx` 新增「agy 新聊天默认 acceptEdits」：能力矩阵未加载时从 FALLBACK 首项解析为 `acceptEdits`，改回 `default` 即红。`agy-capability-and-login.test.ts` (a)(d) 同步（默认 acceptEdits、fallback 镜像与能力表同序）→ 4/4 绿。

**AC3/AC6 读数**：
`[agy-mode] order=new@3 set_mode@4 prompt@5 set_mode=accept-edits`（new→set_mode→prompt）；
`[agy-mode] dedupe set_mode=accept-edits`（同模式两轮只发一次）；
`[agy-mode] switch set_mode=accept-edits,plan,default approvals=1 executed=2`（同一 resident 进程、无 MCP reconfigure）。

**AC4/AC5 读数**（fake 会话初始为 accept-edits，确保 default 臂真的依赖本轮的 set_mode）：
`[agy-mode] default decision=allow executed=true stop=end_turn`；
`[agy-mode] default decision=deny executed=false stop=end_turn`；
`[agy-mode] acceptEdits cards=0 executed=1 stop=end_turn`；
`[agy-mode] plan cards=0 executed=0 stop=end_turn`。
marker 文件由 fake 仅在命令「真的执行」时写入；deny 与 plan 均不写。

**AC7 读数**：
`[agy-mode] current_mode_update live=plan/plan`（agent 在轮内自行切模式，driver 消费帧后 `readSession()` 立即变为 plan，writer 收到 `status:'permission_mode'`）。
前端 `agyPermissionModeNotice.test.tsx`：真实 `useChatRealtimeHandlers` 读到 `permission_mode` 帧 → `onPermissionModeLive` 收 typed facts → 页面比较式产生 mismatch → 真实 `ComposerPermissionModeNotice` 渲染且可 dismiss。

**AC8 命令读数**：
- `npm run typecheck` exit 0（client + server + scripts 三段 tsc 全绿）。
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-permission-mode.test.ts server/modules/providers/tests/agy-permission-bridge.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` → `tests 25 / pass 25 / fail 0`。
- `npx playwright test e2e/agy-permission.spec.ts` → `5 passed (17.2s)`：allow 执行 / deny 不执行 / Accept Edits 无卡执行 / Plan 不执行且 end_turn / 浏览器关闭时无人值守拒绝且不挂起；四条模式腿全部经 composer picker 切换。
- `architecture-ratchet` + `server-import-cycle-budget` → `tests 20 / pass 20 / fail 0`；三个 oversize 文件通过「抽既有函数到同目录新文件」保持不高于基线（driver 918≤923、ChatComposer 1686≤1759、ChatInterface 1766≤1786）。
- `scripts/suite-duration-baseline.tsv` 追加新 server 测试 `1472 server/modules/providers/tests/agy-permission-mode.test.ts`；`quay-test-script.test.ts`（含 AC7 覆盖率闸）`pass 20 / fail 0`。

**AC9 负控制（真实执行）**：临时删除 `dispatchTurn` 的 `applyAgyTurnModeForTurn` 调用后重跑同一文件：
`✖ AC3 mode order`、`✖ AC3 dedupe`、`✖ AC4 default arm`、`✖ AC5 accept/plan`、`✖ AC6 mid-session switch`，`ℹ pass 2 / fail 5`（AC1/AC2 与 AC7 不依赖该步，保持绿）。恢复提交版本后 `ℹ tests 7 / pass 7 / fail 0`。

**真实 CLI 探针（DoD 部分，如实记录）**：
- Google Official OAuth 路线（agy 1.5.28）：模型回合返回 `⚠ Individual quota reached … Resets in 79h14m`，三臂无法产生工具调用，因此该路线上的 DoD 行为读数不存在。
- 本机 gateway profile `tokyo-alpha`（`http://127.0.0.1:26510`，wire `openai`，模型 `v4.1flash`，secret 仅进 child env）：真实 `agy acp` 三臂探针得到
  `set_mode accept-edits → {}` 且 `current_mode_update accept-edits`；`set_mode plan → {}` 且 `current_mode_update plan`；default 臂 `session/request_permission {run_command, options:allow,deny}`，allow 后 `tool_call_update status=completed` 且输出 `AGY_MODE_REAL_DEFAULT`。
  **与本任务 DoD 的偏差**：在已安装的 1.5.28 上，`accept-edits` 与 `plan` 两臂仍然为 `run_command` 发 `session/request_permission`，allow 后命令仍执行（acceptEdits/plan 文本分别为 `AGY_MODE_REAL_ACCEPTEDITS` / `AGY_MODE_REAL_PLAN`）。即 1.5.28 的 accept-edits 只对文件编辑免审批，plan 也未阻止这条显式命令。fake 行为按本任务 AC5 的书面契约实现（Default ask、acceptEdits 直接执行、plan 不执行），其语义在 1.5.28 上未被复现；任务 DoD 指定的「真实 agy 2.1x」在本机不可得，故真实 app 三臂 DoD 记为 not evaluated（不是通过）。本任务交付的 AC 全部由 fake 产品路径 + 真浏览器 e2e 覆盖；真实 2.1x 的语义差异需要单独复核/立案。

该轴仍暗,理由:本任务是 agy 权限模式生效与 UI 通知的缺陷修复，未改变或新增 L_D/L_G 结构读数轴。

## Touches

- tasks/agy-permission-mode-effective.md (self)
- server/modules/providers/list/agy/host/agy-resident-launch.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/host/agy-turn-settings.ts (new)
- server/modules/providers/list/agy/acp/agy-acp-client.ts
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-session/hooks/useChatRealtimeHandlers.ts
- src/modules/chat/tests/sessionPermissionMode.test.tsx
- src/modules/chat/tests/agyPermissionModeNotice.test.tsx (new)
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat-composer/composer/ComposerNotices.tsx (new)
- src/modules/chat-composer/index.ts
- src/modules/chat/ChatInterface.tsx
- src/modules/chat/hooks/useComposerControlNotices.ts (new)
- server/modules/providers/tests/agy-permission-mode.test.ts (new)
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-custom-endpoint.test.ts
- server/modules/providers/tests/agy-profile-launch-restore.test.ts
- server/modules/providers/tests/agy-gateway-auth-contract.test.ts
- server/modules/providers/tests/agy-capability-and-login.test.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- e2e/agy-permission.spec.ts
- e2e/support/agy-fake-acp.mjs
- docs/proposals/agy-provider-integration.md
- scripts/suite-duration-baseline.tsv
