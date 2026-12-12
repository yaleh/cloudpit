---
id: agy-permission-bypass-session-grant
title: agy 常驻默认 bypassPermissions：broker 会话级 auto-allow + descriptor scope +
  provider-aware 文案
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

现场读数（2026-12-12，会话 `e74b16f4-9bcf-4a8d-a11c-14fb12fc4ce5`）：provider `agy`、`permission_mode=acceptEdits`、`mode_source=explicit`、`lifecycle_mode=resident`、gateway profile `tokyo-alpha`、模型 `v4.1flash`。transcript 在 8m34s 内产生 **66 次 `run_command`**（65 执行成功，1 次在 step 87 被 deny）；命令是 fan-in 排查常见的 `ls`/`cat`/`grep`/`git log`/`node -e`。当前 AGY 的 `acceptEdits` 只自动批准**文件编辑**，`run_command` 仍然每条都发 `session/request_permission`；AGY 1.5.29 的选项只有 `allow_once`/`deny`，CloudPit 的 AGY descriptor 又是 `alwaysAllowMode:'none'`，卡片只有 Deny / Allow once，55s 超时即 deny。结果就是每条 shell 命令一张卡，几乎不可用。

本机实测（agy 1.5.29 + gateway `tokyo-alpha` + `v4.1flash`，固定 prompt 用 `run_command` 执行 `echo`）：

- 默认 `default`：1 次 permission request（`allow_once`/`deny`），allow 后命令执行。
- `session/set_mode=accept-edits`：仍然 1 次 permission request（同一组选项）——`acceptEdits` 对命令无效。
- `agy acp --dangerously-skip-permissions`：0 次 permission request。
- `agy --mode auto acp --sandbox`：仍然 1 次 permission request；ACP `session/new` 只广告 `default`/`accept-edits`/`plan`，不广告 `auto`。
- `agy --settings <file with toolPermission=always-proceed> acp`：仍然 1 次；per-process settings 路由在 ACP 下未生效。

根因不是 AGY 单点故障，而是 CloudPit 把 AGY 的两个正交轴压成了一个：

1. **Agent mode**（ACP 实时）：`default` / `accept-edits` / `plan`。
2. **Tool permission**（进程启动期）：`request-review` / `proceed-in-sandbox` / `always-proceed` / `strict`。

当前 `agyResidentModeId()`（`server/modules/providers/list/agy/host/agy-resident-launch.ts:293`）只映射 agent mode；`agyResidentLaunchFacts()` 是裸 `args:['acp']`（`:322`）；能力行 `permissionModes:['acceptEdits','default','plan']`、`defaultPermissionMode:'acceptEdits'`（`server/modules/providers/services/provider-capabilities.service.ts:562-563`）。AGY 是唯一没有 `residentPermissionMode:'bypassPermissions'` 的常驻 provider：Claude 是 `RESIDENT_PERMISSION_MODE='bypassPermissions'`（`server/modules/providers/list/claude/lifecycle/resident-process.types.ts:181`），Codex/CodeBuddy 的能力行也 pin 同一姿态（`provider-capabilities.service.ts:151,257,364`）。Claude 的注释写明常驻进程“nobody is guaranteed to be watching”，不能把一轮 park 在不在场的人身上；AGY 现在正是这个状态，并且无人值守时 broker 直接 deny（`server/modules/providers/list/agy/acp/agy-acp-permissions.ts:180-181`），后台 AGY 命令型任务会全部失败。

UI 层还有两处放大了问题：

- `src/shared/constants.ts:549` 的 AGY descriptor 是 `alwaysAllowMode:'none'`，卡片不渲染 “Always allow”，也没有 “Switch to Bypass Permissions and continue”。
- `src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx:157-158` 对所有 provider 使用 `codex.modes.*` / `codex.descriptions.*`；于是 AGY 的 `acceptEdits` 显示成 “All commands run automatically within the workspace…”（`src/modules/i18n/locales/en/chat.json:106`），与实际行为相反。

采用的方向（owner 已确认选 A）：**不靠启动 flag，而在 broker 层做 session 级 auto-allow**。

- AGY 能力矩阵加入 `bypassPermissions`，设为 `defaultPermissionMode`，前端 fallback 镜像同序。
- AGY descriptor `alwaysAllowMode:'scope'`，复用 `codebuddy-permission-always-allow` 已打通的 `scope:'always'` 决策字段和 `codebuddy-approval-quick-exit` 已有的快捷出口 UI。
- `AgyPermissionBroker` 增加 `decideWithoutAsking`：当 resident session 的有效 app mode 是 `bypassPermissions`，或该 session 已有 `scope:'always'` grant 时，直接回 allow 并记录 audit notification，不弹卡。
- `onSettled`：客户端 `{allow:true,scope:'always'}` 时把 grant 记到该 app session；grant 是内存态、随 session/host 关闭清除，不写 DB、不跨 session。
- `applyAgyTurnMode` 把 app 的 `permissionMode` 存到 resident session；`turn.options.permissionMode` 缺省时按能力矩阵的 `defaultPermissionMode`（bypass）解析，覆盖 restored/null row。`bypassPermissions` 没有对应 ACP mode id，不得发未知 `session/set_mode`；`permission_mode` 状态帧要如实报告 `bypassPermissions`，页面不得误报 runtime 仍在 `default`。
- P0.5：`ComposerPermissionMenu` 改为 provider-aware（为 AGY 增加独立 locale key）；AGY 的 `acceptEdits` 文案必须明说“只自动批准文件编辑，shell 命令仍然询问”。

边界：

- 本任务**不改启动 args**，不引入 `--dangerously-skip-permissions`；启动 flag 是需要 host 重启且会让现有 bridge 不可达的备选路径，另案讨论。
- 不新增 `residentPermissionMode` 或 legacy DB 修复；无 mode 的会话由 `applyAgyTurnMode` 的有效模式回落覆盖。
- 不在组件里写 `provider === 'agy'` 分支；能力矩阵/descriptor 驱动。
- 客户端 auto-allow 会放行 agent 主动升级上来的请求（包括 AGY 的 Ask 规则）；AGY 自己的 deny 规则仍在请求发出前生效。这个语义要写进 broker 的注释，不能把 A 说成等同于 AGY 的 `always-proceed`。
- 共享 broker contract 不改；只用已有的 `decideWithoutAsking` / `onSettled` 钩子（`server/modules/providers/shared/base/approval-broker.contract.ts:96-112`，`approval-broker.ts:140`）。

<!-- dedup-ref -->
- 与 `agy-permission-mode-effective`（done）不同：那条完成 `session/set_mode` 的应用、`default` 真正 Ask、`acceptEdits` 默认；其 Evidence 已记录 1.5.28 上 `accept-edits`/`plan` 仍对 `run_command` 发权限请求，真实 2.1x DoD 为 not-evaluated。本条把默认姿态改为 `bypassPermissions` 并补 session 级 grant，不重复 set_mode 实现。
- 与 `codebuddy-permission-always-allow`（done）不同：那条把 `scope:'always'` 做成 provider-neutral 决策字段并测 CodeBuddy 的 `allow_always`；AGY 只有两选项，本条不选 `allow_always`，而是在 broker 里把 scope 记成 session grant，并用 `decideWithoutAsking` 自动回答后续请求。
- 与 `codebuddy-approval-quick-exit`（done）不同：那条做卡片上的运行中出口 UI；本条只让 AGY 的 descriptor 进入 `scope` 分支，并让 quick-exit 的 `bypassPermissions` 在 AGY 能力矩阵里真实存在（否则 `resolvePermissionModeForProvider('agy','bypassPermissions')` 会回落到 `acceptEdits`，按钮会撒谎）。
- 与 `agy-provider-m3-permission-bridge`（done）不同：M3 建 allow/deny 映射与无人值守拒绝；本条在它之上加 bypass 与 session grant，保留 allow/deny 路径作为 Ask 模式。
- 机制 grep：`tasks/*.md` 中按 `decideWithoutAsking`、`alwaysAllowMode`、`bypassPermissions` + `agy` 检索，无 todo/ready 任务认领本机制。

## AC

- [ ] (AC1 能力矩阵与前端镜像) `getProviderCapabilities('agy').permissionModes` 以 `bypassPermissions` 开头并包含 `acceptEdits`/`default`/`plan`，`defaultPermissionMode === 'bypassPermissions'`；`src/modules/chat-session/hooks/useChatProviderState.ts` 的 `FALLBACK_PERMISSION_MODES.agy` 同序，`resolvePermissionModeForProvider('agy','bypassPermissions') === 'bypassPermissions'`（不得回落到 `acceptEdits`）。
- [ ] (AC2 descriptor 与卡片出口) `PROVIDER_DESCRIPTORS.agy.alwaysAllowMode === 'scope'`；前端测试用 AGY context 渲染 `PermissionRequestsBanner`，断言出现 “Always allow” 与 “Switch to Bypass Permissions and continue”，点击 Always allow 发送 `{allow:true,scope:'always'}`，quick exit 的 `selectPermissionMode` 收到 `bypassPermissions`；`none`/`remember-entry` 臂不出现这些动作。不得新增 `provider === 'agy'` 分支。
- [ ] (AC3 bypass 正臂) `applyAgyTurnMode` 把有效 app mode 存到 resident session（请求值，或 `turn.options.permissionMode` 缺省时按能力矩阵 `defaultPermissionMode`）；`bypassPermissions` 不发未知 `session/set_mode`。`AgyPermissionBroker.decideWithoutAsking` 对 bypass session 返回 allow（`decidedBy:'bypass_mode'` + audit notification），fake ACP 的 `run_command` **0 张卡**且命令真实执行（marker 落盘）。
- [ ] (AC4 default/acceptEdits 负臂) 同一 fake 会话：`default` 下 `run_command` 仍发 1 次 `session/request_permission`，卡片 1 张，Allow 后执行、Deny 后不执行；`acceptEdits` 下 `run_command` 仍然 1 张卡并执行（用这条把“acceptEdits 只自动批准编辑”的语义钉住，不能让它被误改成 0 卡）。
- [ ] (AC5 无人值守臂) `connectedClientCount() === 0` 时：bypass session 的请求由 `decideWithoutAsking` 自动 allow，命令执行；default session 的请求仍走 `unattendedAction:'deny'`，记录 `permission.unattended_refused`，turn 正常结束不挂起。证明 AGY 后台常驻命令型任务可用，且 Ask 模式仍安全拒绝。
- [ ] (AC6 session grant 臂) `default` 第一条请求弹卡；客户端发 `{allow:true,scope:'always'}`：当前请求按 allow 执行；`onSettled` 把 grant 记到该 app session；第二条同 session 请求 **0 张卡**并执行；另一个 app session 仍弹卡；session 关闭/ host 关闭后 grant 清除，不跨 session 泄漏。
- [ ] (AC7 实时切回 default 臂) 从 `bypassPermissions` 切到 `default`（composer/下一轮，不重启 host、不调 MCP `session_reconfigure`）：下一条命令重新弹 1 张卡；再切回 bypass：下一条 0 卡。断言 host pid 不变、没有 host restart，且 `permission_mode` 状态帧在 bypass 期间报告 `bypassPermissions`（不得报告 `default`），前端 `agyPermissionModeNotice` 不出现假 mismatch。
- [ ] (AC8 provider-aware 文案 + locale digest) `ComposerPermissionMenu` 改为 provider-aware：AGY 的 `default`/`acceptEdits`/`bypassPermissions`/`plan` 描述分别准确说明“命令也询问 / 只免编辑、命令仍询问 / 全免 / 不执行”；12 个 `src/modules/i18n/locales/*/chat.json` 都补齐 AGY 新 key，不删除既有 key；`src/modules/chat/tests/inlineQuoteChip.test.tsx:338-339` 的 en/zh-CN chat.json key-set sha256 按合并后的树重测并更新（不得放宽判据）。若最终选择 descriptor 内联文案而非新增 locale key，必须在 Evidence 说明并证明不触发 digest 变化；默认执行新增 key 路径。
- [ ] (AC9 门与负控制) `npm run typecheck` exit 0；目标 server 测试（`agy-permission-mode`、`agy-permission-bridge`、`agy-resident-acp`、`agy-capability-and-login`）与前端测试（`sessionPermissionMode`、`permissionPromptReplay`、`agyPermissionModeNotice`、`inlineQuoteChip`）全绿；`architecture-ratchet`、`server-import-cycle-budget` 全绿；e2e `e2e/agy-permission.spec.ts` 若扩展则 exit 0；scoped suite 通过。负控制：临时删掉 `decideWithoutAsking` → AC3/AC5 红；把 descriptor 改回 `none` → AC2 红；把 `applyAgyTurnMode` 的 session 存储去掉 → AC6/AC7 红；恢复后全绿，记录变异 diff。若新增 server 测试文件，必须补 `scripts/suite-duration-baseline.tsv` 并过 AC7 覆盖率闸；不得新增 oversize 基线外文件。

## DoD

真实 agy 1.5.29+（或更新）+ 真实 app，走 gateway profile（`tokyo-alpha`，模型 `v4.1flash`；secret 只进 child env），在真实页面上按以下六条腿执行并留证：

1. **bypass 正臂**：新建 AGY resident 会话（默认 `bypassPermissions`），发一条会触发 `run_command` 的 prompt；页面不出现审批卡，命令真实执行，transcript 有输出。
2. **default 负臂**：同一会话切到 `default`，再发一条 `run_command`；出现 1 张卡，Allow 后执行，Deny 后不执行且该轮正常结束。
3. **acceptEdits 负臂**：切到 `acceptEdits`，再发一条 `run_command`；仍然出现 1 张卡并执行——确认我们没有把“只免编辑”误实现成“全免”。
4. **无人值守臂**：在 bypass 会话中关闭浏览器（或从未连接），发一条 `run_command`；命令仍执行，服务端记录 auto-allow；在 default 会话同样关闭浏览器，命令被 `permission.unattended_refused` 拒绝且不挂起。
5. **session grant 臂**：在 default 会话第一张卡点 “Always allow”，再发一条同工具命令；第二张卡不出现并执行；另开一个 default 会话仍会弹卡。
6. **实时切回 default**：从 bypass 切回 default，再发命令；卡重新出现；host pid 不变、无重启。

另在真实页面读 AGY 权限菜单：`acceptEdits` 描述必须明说“命令仍会询问”，`bypassPermissions` 描述说明全免；截图存 `tmp/` 并在 Evidence 引用。若真实模型路由不可用（配额/凭据），必须如实记录 not-evaluated 并保持任务未完成，不得用 fake 绿代替。把 ACP 帧、server log、页面截图、locale digest 旧/新值贴进 Evidence。

## Evidence

本任务尚未执行（status: todo）。实现与验收后在此填入：ACP `session/request_permission` 计数与选项、`permission_mode` 状态帧、server/client 测试命令与 pass/fail、e2e/真实页面截图路径与读数、locale digest 旧/新值、负控制变异 diff。不得用计划、意图或 transcript 叙述替代实测证据。

## Touches

- tasks/agy-permission-bypass-session-grant.md (self)
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/list/agy/acp/agy-acp-permissions.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-turn-settings.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/tests/agy-permission-mode.test.ts
- server/modules/providers/tests/agy-permission-bridge.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-capability-and-login.test.ts
- server/modules/providers/tests/helpers/fake-agy-executable.ts
- src/shared/constants.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat-composer/composer/menus/ComposerPermissionMenu.tsx
- src/modules/chat-composer/composer/ChatComposer.tsx
- src/modules/chat/tests/sessionPermissionMode.test.tsx
- src/modules/chat/tests/permissionPromptReplay.test.tsx
- src/modules/chat/tests/agyPermissionModeNotice.test.tsx
- src/modules/chat/tests/inlineQuoteChip.test.tsx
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
- e2e/agy-permission.spec.ts
- scripts/suite-duration-baseline.tsv
- docs/proposals/agy-provider-integration.md