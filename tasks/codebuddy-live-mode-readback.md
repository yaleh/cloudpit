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

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` exit 0：新增臂用夹具帧驱动 `readCodebuddyAcpCurrentMode`，断言 `current_mode_update{currentModeId:'default'}` 与 `config_option_update` 的 mode 选项都能读出值，非 mode 帧返回 null。
- [x] 同文件（或新增 `codebuddy-live-mode.test.ts`）新增 fake-ACP 臂：fake 在 `session/new` 公布 `currentModeId:'default'`，turn 带 `permissionMode:'bypassPermissions'`，在 `set_mode` 回复之后、`session/prompt` 之前发 `current_mode_update{currentModeId:'bypassPermissions'}`；断言 driver 在 active-turn guard 之前把该帧记进 `readSession()` 的 mode 读数，且 writer 上恰有一条 `kind:'status', status:'permission_mode'` 携带 `modeId`/`permissionMode`。
- [x] 不一致臂：fake 在 `set_mode` 之后仍回 `currentModeId:'default'`（即 agent 未接受），断言 driver 记录的是**运行态** `default` 而不是 requested `bypassPermissions`，并发出 `permission_mode` 帧；`session/prompt` 不得在未被确认的模式下发出（对照 agy 的 `applyAgyTurnModeForTurn` 返回 false 语义）。
- [x] 拒绝臂：fake 让 `session/set_mode` 回 `-32603 Invalid mode`，断言该轮收到可见 `error` + `complete` 终态帧、无 `session/prompt`、无未终结的工具行；日志/读数写明 requested 与实际拒绝。
- [x] 回归臂：`codebuddy-resident-acp`、`codebuddy-model-catalog`、`codebuddy-permission-bridge`、`agy-permission-mode`、`agy-permission-mode-effective` 相关的既有读数不变；`npm run typecheck` exit 0。
- [x] 静态门：`server/shared/tests/architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；若因本任务增长需上调 oversize 基线，按 RECORDED CHANGE 流程登记并把基线文件列入 Touches，不得悄悄放宽。
- [x] 负控制：临时删掉 `handleUpdate` 中的回读分支，AC2/AC3 必须红；恢复后全绿，把变异 diff 写入 Evidence。

## Evidence

- AC1/AC2/AC3/AC4（fake-ACP 臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` → `tests 10 / pass 10 / fail 0`（≈1.35s）。`(g)` 夹具帧读回：`current_mode_update`、`config_option_update`（`id` 或 `category==='mode'`）都读得出，非 mode 帧 null。`(h)` `session/new` 公布 `default`、turn 请求 `bypassPermissions`，driver 写入 `readSession().permissionMode='bypassPermissions'`/`modeId` 同名，writer 恰一条 `status:'permission_mode'`（`modeId`/`permissionMode` 均 bypass），且 wire 顺序为 readback#9 < prompt#11 ⇒ prompt 只在确认后发出。`(i)` `FAKE_CODEBUDDY_IGNORE_MODE=1`（`set_mode` 回 `{}` 但运行态仍 default）：reading 为 `default`、恰一条 `permission_mode` 帧（default）、`prompt=none`、`CODEBUDDY_MODE_NOT_CONFIRMED` + `complete exitCode=1`。`(j)` `permissionMode:'not-a-mode'` → fake `-32603`：`CODEBUDDY_MODE_SET_FAILED` 的 error 帧内容含 requested、`complete exitCode=1`、无 `session/prompt`、无 tool 行、reading 仍 `default`、busy=false。
- AC5 回归：`npx tsx --tsconfig server/tsconfig.json --test codebuddy-resident-acp.test.ts codebuddy-model-catalog.test.ts codebuddy-permission-bridge.test.ts agy-permission-mode.test.ts` → `tests 30 / pass 30 / fail 0`；`npm run typecheck` exit 0（client + server + scripts 三个 project）。`agy-permission-mode-effective` 无独立测试文件，其读数由 `agy-permission-mode.test.ts` 的 AC7（`current_mode_update` 被消费并转发）覆盖，7/7 绿。
- AC6 静态门：**本任务 delta 为 0 条新违规**。`architecture-ratchet.baseline.json` 按 RECORDED CHANGE 登记 `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts` 859 -> 923（回读分支、帧发射、确认 seam 与 timeout 选项），基线文件已在 Touches。并入 develop 后两文件仍只剩 develop 的**既有红**——非本任务引入，并在干净 develop worktree（`/tmp/ratchet-develop`，detached `develop`，未改任何文件）上逐字复现：architecture-ratchet `(AC1)` 的 10 条 oversize 读数（`server/index.ts 2993→2996` 起）与 `(AC4)`；server-import-cycle-budget `(b)(c)(g)` 的 dsh 目录环。两棵树的 `AssertionError` 首行逐字相同，且 `codebuddy` 不出现在任何违规列表中 ⇒ fan-in 的 baseline-red 等价判定为 exempt（只有新增/变化的红才 hard-red）。`npm run lint`（改动文件）exit 0。
- AC7 负控制（2026-12-11 续轮重跑）：临时删去 `handleUpdate` 的回读分支（`void readCodebuddyAcpCurrentMode; void recordCodebuddyLiveMode;`），变异后 `tests 10 / pass 8 / fail 2`：`(h)`、`(i)` 红（各 ~2050ms 读回超时），其余 8 臂仍绿；`git checkout --` 恢复后 `tests 10 / pass 10 / fail 0`，工作树干净。
- 落位：读者/帧词表 `acp/codebuddy-acp-normalize.ts`；会话写路径与确认 waiter `host/codebuddy-live-mode.ts`（新 sibling，`ResidentSession` 以交叉类型满足其结构）；`set_mode` 拒绝/未确认的终态语义 `host/codebuddy-model-recording.ts`；driver 在 active-turn guard 前记录并在变化时发帧。
- 续轮复核（2026-12-11）：合并 develop 后重跑窄测 10/10、兄弟 30/30、`npm run typecheck` exit 0、anti-drift OK（8 个改动文件全部在 Touches 内）、`task_check` 7/7。
- 2026-12-12 续轮 · 合并 develop（`009f052a4`）：两处真实冲突按语义解决。`codebuddy-host-driver.ts` 取联合——保留本分支的 `awaitModeReadback` 注入（`awaitCodebuddyLiveMode`），同时采用 develop 的 `buildCodebuddyPromptBlocks` 重命名（文件资源，2026-12-11 实测）。`architecture-ratchet.baseline.json` 取 develop 的 note 再追加本任务 RECORDED CHANGE；条目按合并后实测登记：`codebuddy-host-driver.ts` 859 -> 923（实测 923）、develop 新增 `server/modules/providers/list/dsh/acp/driver.ts` 841（实测 841）。合并后窄测 10/10、`npm run typecheck` exit 0、anti-drift OK。
- 2026-12-12 续轮 · 真实 codebuddy 2.190.0 + 真实 app（隔离实例）DoD：本 worktree `009f052a4` 构建，`dist-server/build-info.json` 与 `/health.buildSha` 均为 `009f052a48131d1cd5435b587ea0a7d8dcc3150b` = 采集时 HEAD；私有 HOME/DB/随机端口（凭证是副本，未改本机 `~/.codebuddy/settings.json`），PATH 上的真实 `codebuddy 2.190.0` 外包一层 ACP 双向字节记录 wrapper，Playwright 真实浏览器。探针 `docs/evidence/codebuddy-live-mode-readback/probe.mjs`，全量读数 `readings.json`，`pageErrors=[]`，host 进程存活。
  - 页面显示与 CLI 一致（UI 切 default → bypass）：A 默认基线（UI `Default Mode`，文本轮）页面 `chat.send.options.permissionMode=default`、CLI `[SandboxFinalState] … permissionMode=default`；因 ACP `session/new` 已是 default，该轮无变化帧（帧是变化通知）。B（UI `Bypass Permissions`，Bash 轮）页面 applied `bypassPermissions`、WS 恰一条 `status:'permission_mode'`（`permissionMode=bypassPermissions`）、`tool_result` 含 marker 且无 `permission_request`、CLI `permissionMode=bypassPermissions`。B2（UI 切回 `Default Mode`）恰一条 `permission_mode` 帧 `default`、ACP `session/set_mode {modeId:'default'}` 后收到 `current_mode_update {currentModeId:'default'}`、CLI `permissionMode=default`。D（UI 再切 bypass）恰一条帧 `bypassPermissions`、ACP 与 CLI 一致。
  - 6 条 CLI 原始行（A,B,B2,C,C2,D）：`default,bypassPermissions,default,bypassPermissions,default,bypassPermissions`（`cli-log-sandbox-lines.txt`），与页面每轮 applied mode 逐轮相同。ACP 正向读数：`session/set_mode` 6 条（B/B2/C/C2/D 的合法 mode + E 的 `not-a-mode`）；`current_mode_update` 5 条 `bypassPermissions,default,bypassPermissions,default,bypassPermissions`；`config_option_update` 7 条（`acp-frames.log`）。
  - 页面消费运行态读数（不一致可见）：C（picker 停在 default，页面 socket 注入 `chat.send options.permissionMode=bypassPermissions`）→ 页面收到 `permission_mode=bypassPermissions` 并渲染 `[data-testid=permission-mode-notice]`：`displayedMode=default`、`liveMode=bypassPermissions`（`04-live-reading-mismatch-notice.png`）；C2（UI 切回 default 再发一轮）读数一致后通知消失（`05-notice-cleared.png`）。
  - 非法 mode 终态（真实 CLI 拒绝）：E（页面 socket 注入 `permissionMode:'not-a-mode'` 且要求跑 Bash）→ 真实 CLI 回 `{"jsonrpc":"2.0","id":15,"error":{"code":-32603,"message":"Internal error","data":{"details":"Invalid mode: not-a-mode"}}}`；页面收到 `kind:'error'` `CODEBUDDY_MODE_SET_FAILED` + `complete exitCode=1`，正文可读失败 `CodeBuddy rejected permission mode "not-a-mode": codebuddy ACP session/set_mode failed: Internal error`（`07-invalid-mode-visible-error.png`）；该臂 ACP delta 无 `session/prompt`、无 `tool_result`（工具未在错误模式下执行），`readings.json` 记 `hasSetModeIllegal=true / hasSessionPrompt=false`。
  - 产物：`probe.mjs`、`readings.json`、`ws-frames.jsonl`（页面 WS 帧）、`acp-frames.log`（ACP 双向原始字节）、`cli-log-sandbox-lines.txt`（CLI 原始 `SandboxFinalState` 行）、`server.log`、7 张页面截图（`01`–`07`）。
该轴仍暗,理由:本任务未产出 archguard 的重复度/守卫（L_D/L_G）读数——改动是 codebuddy provider 的运行态回读与确认语义，不新增可量的架构轴。

## DoD

真实 codebuddy 2.190.0 + 真实 app（隔离实例，私有 HOME 的凭据副本，不得改本机 `~/.codebuddy/settings.json`）：建一个 codebuddy resident 会话，用 UI 把权限模式切到 `default`（Always Ask）再切回 `bypassPermissions`，读 ACP 双向帧与 CLI 日志，证明页面显示的 mode 与 CLI `SandboxFinalState … permissionMode=` 一致，且每轮 `current_mode_update` 都在页面产生正确的 `permission_mode` 读数；再人为让 `set_mode` 收到非法 mode，页面必须显示可读失败而不是让工具在错误模式下执行。贴出帧、CLI 原始日志行与页面截图。只让 fake 全绿不算完成。遵守 backend-module-standards 的「Verify the result」九条，跑窄测试后按环境跑 `npm run build` / `npm run typecheck` / `npm run lint`。

## Touches

- tasks/codebuddy-live-mode-readback.md (self)
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/host/codebuddy-live-mode.ts
- server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts
- server/modules/providers/tests/codebuddy-resident-selection.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)
- docs/evidence/codebuddy-live-mode-readback/probe.mjs
- docs/evidence/codebuddy-live-mode-readback/readings.json
- docs/evidence/codebuddy-live-mode-readback/ws-frames.jsonl
- docs/evidence/codebuddy-live-mode-readback/acp-frames.log
- docs/evidence/codebuddy-live-mode-readback/cli-log-sandbox-lines.txt
- docs/evidence/codebuddy-live-mode-readback/server.log
- docs/evidence/codebuddy-live-mode-readback/01-default-mode-turn.png
- docs/evidence/codebuddy-live-mode-readback/02-bypass-mode-tool-ran.png
- docs/evidence/codebuddy-live-mode-readback/03-switch-to-default.png
- docs/evidence/codebuddy-live-mode-readback/04-live-reading-mismatch-notice.png
- docs/evidence/codebuddy-live-mode-readback/05-notice-cleared.png
- docs/evidence/codebuddy-live-mode-readback/06-switch-back-to-bypass.png
- docs/evidence/codebuddy-live-mode-readback/07-invalid-mode-visible-error.png

## Blocker

**2026-12-11T02:51:20.874Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (584/584 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：33b00cd2-afe3-4217-a691-8122fb2dd3fc

**2026-12-11 续轮 — 真因复核（与本任务改动无关，仓库级）**

- 上一轮 suite 不是本任务代码红：584 个文件里 583 个有终态（合计 pass 4597 / fail 24，24 条红全部落在既有文件：claude-resident-*、dsh-*、session-hosts-*、静态门等）；唯一没有终态的是 `server/modules/providers/tests/claude-resident-permissions.test.ts`（无 `.res`，`.out` 记 `duration_ms≈273600`、`cancelled 1`、`'Promise resolution is still pending but the event loop has already resolved'`）。它一个文件挂住，240s 无任何文件完成 ⇒ watchdog `guard=silence reason=hung` ⇒ suite 判 incomplete。
- 与分支无关：同一文件在 develop 检出（`author`=`develop`=`1fe00c5c7`，不含本任务 4 个提交）上逐字复现（`timeout 100` → rc=124，同一断言消息）；本任务 8 个改动文件都不在其 import 图内。
- 复现：单文件单独跑（`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/claude-resident-permissions.test.ts`，timeout 200 内挂住）与 suite 并发跑都挂；挂起前日志末三行是 `Database connection closed` → `Database schema applied` → `Running migration: Adding service_profile_id column to sessions table` 之后再无输出，疑似测试收尾后仍有一条延迟打开的数据库连接去迁移共享库（`~/.cloudpit/auth.db` 的 mtime 与该次运行同一分钟），并发 suite 下被锁住 —— 属测试隔离缺陷，应另立任务修复；同一时刻 `gap-codebuddy-model-catalog-refresh` 的 suite 也停在 server phase 无进展。
- 本任务侧复核读数（合并 develop `1fe00c5c7` 后）：AC1–AC4 `codebuddy-resident-selection` 10/10；AC5 兄弟四文件 30/30；AC7 负控制变异后 8/10（(h)(i) 红）恢复后 10/10；`npm run typecheck` exit 0；anti-drift OK（8/8 文件在 Touches 内）；`task_check` 7/7 可 done。

## Needs-Human

**执行 2026-12-11T03:54:54.036Z — 停派终止（失败无法归因，⛔ 不再重派）**

- 阻碍原因：exited-not-landed 失败无法归因（基建/契约疑似，非实现缺陷）——停止重派，⛔ 不再拿新会话撞同一堵墙：suite red could not be attributed to any failing test file in 2 consecutive rounds (bounded to at most one retry) — infra/contract suspected, not an implementable defect (parser extracted 0 of 1 failing lines and attributed none to a file; pseudo-stage tokens: suite-watchdog); stopping instead of spending another worker session
- 失败步/判词：step=suite: incomplete suite (584/584 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：250a7b86-512d-41e0-a475-e4a3a33144bd
- suite 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-suite-codebuddy-live-mode-readback~wk-prod-anchor~1796959866110-987b98.log
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-codebuddy-live-mode-readback-wk-prod-anchor.log

**2026-12-12T01:06:31Z — 人类授权重发（解阻复核 + 两项附加要求）**

- 解阻证据（develop 树实测，2026-12-12 09:05 CST，develop tip `3c437fd2f`）：
  - `server/modules/providers/tests/claude-resident-permissions.test.ts`（上一轮唯一无终态、240s 挂住并令 suite 判 incomplete 的文件）→ 2/2 pass，3.2s
  - `server/shared/tests/architecture-ratchet.test.ts` → 6/6；`server/shared/tests/server-import-cycle-budget.test.ts` → 14/14；`server/shared/tests/cloudpit-goal-exit-gate.test.ts` → 3/3
  - 全量 suite round 2312–2314 连续 `green / complete`；最后一轮 2026-12-12 03:13 CST：1031 pass / 0 fail / complete
- 分支状态：`task/codebuddy-live-mode-readback` 相对 develop 8 ahead / 213 behind；`git merge-tree HEAD develop` 报两处内容冲突（见下）。
- 裁决：旧停派判词指向的仓库级红已消失，非本任务实现缺陷；人类在会话中明确授权重新排队（needs-human → todo）。
- 重发附加要求（本轮必须完成，不得跳过）：
  1. 合并 develop 时解决两处真实冲突：`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts`（develop 已把附件构建切换为 `buildCodebuddyPromptBlocks`，与本分支新增的 import 相邻）与 `server/shared/tests/architecture-ratchet.baseline.json`（按合并后实测行数重新登记，遵守只降不升与 RECORDED CHANGE 流程）。
  2. `## DoD` 的真实 codebuddy 2.190.0 + 真实 app 证据仍是必做项：fake-ACP 10/10 不算完成。须在 Evidence 贴出页面 mode 读数/截图、ACP 双向 `current_mode_update` 帧，以及 CLI `SandboxFinalState … permissionMode=` 原始日志行；若环境无法满足，必须如实记录 not-evaluated 并停在 needs-human，不得声称完成。
