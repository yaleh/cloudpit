---
id: codebuddy-live-mode-readback
title: codebuddy resident 运行态权限模式回读：current_mode_update/config_option_update
  读出权威 mode、发 permission_mode 帧、set_mode 拒绝变终态（后端）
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

本任务只改 `server/` 下的后端代码，遵循 `.agents/skills/backend-module-standards`（模块归属 `server/modules/providers/list/codebuddy/`、跨模块只经 `index.ts`、共享类型/工具按一处/多处规则落位、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 之外新增 provider-id 分支）。前端侧的告警 UI 由 `codebuddy-mode-mismatch-notice` 承接，本任务不改 `src/`。

### 现场读数（2026-12-10 事故的同型缺口）

- `codebuddy-acp-normalize.ts:452-462`：`available_commands_update` 已被 `readCodebuddyAvailableCommands` 取走，但 `current_mode_update` 与 `config_option_update` 被当控制态直接 `return []`；没有任何代码读它们的权威 mode。
- `codebuddy-model-recording.ts:174-176`：`applyCodebuddyTurnSelection` 在 `session/set_mode` 成功后**乐观写入** `session.permissionMode = requestedMode`，从不与 ACP 运行态核对；且 `await request('session/set_mode', ...)` 无 try/catch，被拒（proposal §2.2 实测非法值 `-32603` 且当前值不变）只会冒泡成通用失败。
- `server/modules/providers/list/codebuddy/` 全目录无 `status:'permission_mode'` 帧；agy 侧的 `createAgyPermissionModeFrame`（`agy-acp-normalize.ts:149-158`）、`readAgyAcpCurrentMode`（`:123-137`）、`agy-host-driver.provider.ts:590-598`（在 `active?.writer` guard 之前读回并发帧）、`agy-turn-settings.ts` 的 `applyAgyTurnModeForTurn`（`:90-120`，set_mode 被拒发 `error` + `complete` 终态并返回 false）是可逐条对照的模板。

事故本身（`codebuddy-resident-apply-selection` / commit `210dcba89` 已修）正是「UI/DB 显示 `bypassPermissions`、ACP 运行态停在 `default`」：12-10 22:55–23:01 的 `~/.codebuddy/logs/2026-12-10/claudecodeui__ced28c2c….log` 有 23 次 `[tool-permission] ASK … mode=default` 与 22 次 `Approval dialog shown`。没有运行态回读，同类不一致仍可复发且用户看不到解释。

### 实现边界

1. 在 `codebuddy-acp-normalize.ts` 加导出的 `readCodebuddyAcpCurrentMode(update): string | null`，读 `current_mode_update.currentModeId` 与 `config_option_update.configOptions[]` 中 `id/category==='mode'` 的 `currentValue`；无值返回 null。导出须写明消费模块（backend standards「Design exports deliberately」）。
2. `codebuddy-host-driver.ts` 的 `handleUpdate`：在 active-turn 提前返回**之前**，用读取器更新 `codebuddy-host-session-state.ts` 的 `ResidentSession.permissionMode`（同一 write path，不新增模块级 mutable binding），变化即向 `activeTurns.get(appSessionId)?.writer` 发 `status:'permission_mode'` 帧，形状与 agy 一致（`{sessionId, modeId, permissionMode, provider:'codebuddy'}`）。
3. `applyCodebuddyTurnSelection`：`set_mode` 失败不得让 prompt 在错误模式下跑——照 agy 把拒绝变成可见 `error` + `complete` 终态并让该轮不继续；成功也不再只凭乐观写入，须以 `current_mode_update` 回读为权威。
4. 若实现跨过约 260 行棘轮，按关注点拆到同目录具名 sibling 文件并由 factory + 注入 seam 组合；不要把共享定义塞进模块本地 `types.ts`/`utils.ts`。

<!-- dedup-ref -->
- 与 `codebuddy-resident-apply-selection`（done）不同：那条把 mode/model 应用到 ACP 会话并定 resident 默认姿态；本条补**运行态回读、不一致可见性与 set_mode 拒绝终态**，是它的观测闭环，不是重做应用路径。
- 与 `agy-permission-mode-effective`（done）同机制不同 provider，且 agy 已实现回读（`readAgyAcpCurrentMode`/`emitAgyPermissionModeFrame`）；本条是 codebuddy 侧补齐。
- 与 `codebuddy-mode-mismatch-notice`（前端）互补：本条产出帧，那条消费帧并做 UI 验证。
- 机制 grep：按 `current_mode_update`、`permission_mode` 帧、`readCodebuddyAcpCurrentMode` 在 `tasks/*.md` 检索，无已认领本改动的 todo/ready 任务。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` exit 0：新增臂用夹具帧驱动 `readCodebuddyAcpCurrentMode`，断言 `current_mode_update{currentModeId:'default'}` 与 `config_option_update` 的 mode 选项都能读出值，非 mode 帧返回 null。
- [ ] 同文件（或新增 `codebuddy-live-mode.test.ts`）新增 fake-ACP 臂：fake 在 `session/new` 公布 `currentModeId:'default'`，turn 带 `permissionMode:'bypassPermissions'`，在 `set_mode` 回复之后、`session/prompt` 之前发 `current_mode_update{currentModeId:'bypassPermissions'}`；断言 driver 在 active-turn guard 之前把该帧记进 `readSession()` 的 mode 读数，且 writer 上恰有一条 `kind:'status', status:'permission_mode'` 携带 `modeId`/`permissionMode`。
- [ ] 不一致臂：fake 在 `set_mode` 之后仍回 `currentModeId:'default'`（即 agent 未接受），断言 driver 记录的是**运行态** `default` 而不是 requested `bypassPermissions`，并发出 `permission_mode` 帧；`session/prompt` 不得在未被确认的模式下发出（对照 agy 的 `applyAgyTurnModeForTurn` 返回 false 语义）。
- [ ] 拒绝臂：fake 让 `session/set_mode` 回 `-32603 Invalid mode`，断言该轮收到可见 `error` + `complete` 终态帧、无 `session/prompt`、无未终结的工具行；日志/读数写明 requested 与实际拒绝。
- [ ] 回归臂：`codebuddy-resident-acp`、`codebuddy-model-catalog`、`codebuddy-permission-bridge`、`agy-permission-mode`、`agy-permission-mode-effective` 相关的既有读数不变；`npm run typecheck` exit 0。
- [ ] 静态门：`server/shared/tests/architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；若因本任务增长需上调 oversize 基线，按 RECORDED CHANGE 流程登记并把基线文件列入 Touches，不得悄悄放宽。
- [ ] 负控制：临时删掉 `handleUpdate` 中的回读分支，AC2/AC3 必须红；恢复后全绿，把变异 diff 写入 Evidence。

## DoD

真实 codebuddy 2.190.0 + 真实 app（隔离实例，私有 HOME 的凭据副本，不得改本机 `~/.codebuddy/settings.json`）：建一个 codebuddy resident 会话，用 UI 把权限模式切到 `default`（Always Ask）再切回 `bypassPermissions`，读 ACP 双向帧与 CLI 日志，证明页面显示的 mode 与 CLI `SandboxFinalState … permissionMode=` 一致，且每轮 `current_mode_update` 都在页面产生正确的 `permission_mode` 读数；再人为让 `set_mode` 收到非法 mode，页面必须显示可读失败而不是让工具在错误模式下执行。贴出帧、CLI 原始日志行与页面截图。只让 fake 全绿不算完成。遵守 backend-module-standards 的「Verify the result」九条，跑窄测试后按环境跑 `npm run build` / `npm run typecheck` / `npm run lint`。

## Touches

- tasks/codebuddy-live-mode-readback.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts
- server/modules/providers/tests/codebuddy-resident-selection.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)