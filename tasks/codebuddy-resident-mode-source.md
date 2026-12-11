---
id: codebuddy-resident-mode-source
title: codebuddy resident 会话行 permission_mode 来源可区分：mode_source 列 + 启动/恢复姿态守护（后端）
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

本任务只改 `server/` 下后端代码，遵循 `.agents/skills/backend-module-standards`（`server/modules/database/` 与 `server/modules/providers/services/` 的既有 barrel/仓储/服务分层、跨模块只经 `index.ts`、共享类型落 `server/shared/`、路由保持薄、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 外新增 provider-id 分支）。前端恢复提示由 `codebuddy-mode-restore-guard` 承接，本任务不改 `src/`。

### 现场读数

- `codebuddy-resident-apply-selection`（commit `210dcba89`，done）把 resident 默认定为 `bypassPermissions`，但明确要求「用户显式选 `default`（Always Ask）仍须生效」；`codebuddy-model-recording.ts:133-135` 因此把 `turn.options.permissionMode` 当作显式选择直接发 `session/set_mode`。
- 会话行 `permission_mode` 由 `server/modules/database/repositories/sessions/sessions.db.ts:879` 的 `SET permission_mode = ?` 写入，`server/modules/providers/services/provider-models.service.ts:600` 与 `sessions.service.ts:637` 读回；`src/modules/chat-session/hooks/useChatProviderState.ts:757` 的 `recordedPermissionMode` 从 `api.providers.sessionActiveModel` 读回并随 `chat.send` 回送。
- 现场 DB（2026-12-11 `~/.cloudpit/auth.db`）：codebuddy 2 条 `bypassPermissions` + 65 条 NULL resident 行，暂未出现遗留 `default`；agy 已有 20 条 `default`，机制相同。修复前的 codebuddy 事故会话 `cb4cc44a-…` 行是 `bypassPermissions`（运行态却停在 `default`），说明「行里写了什么」与「本次是不是用户显式选的」是两个不同事实。
- 风险：任何修复前遗留 `permission_mode=default` 的 codebuddy 会话，或用户选过 Always Ask 后重开的会话，恢复时 composer 读回 `default` 并随 send 回送，driver 忠实应用 → 工具逐项弹审批卡（12-10 事故里 23 次 ASK / 22 次 `Approval dialog shown` 的形态）。目前无法区分「显式选择」与「历史遗留/继承值」，也无法在服务端给出可见解释。

### 实现边界

1. 给 `sessions` 行新增可空的 `mode_source`（`explicit` / `inherited` / `legacy` 或等价闭集），经 `server/modules/database/migrations.ts` 的 `ensureColumns` 与 `server/modules/database/schema.ts` 同步（迁移须读现有行安全默认，不得把 65 条 NULL 行重写成新值）；类型放 `server/modules/database/repositories/sessions/sessions.db.ts` 的行类型，不建模块本地 `types.ts`。
2. 写路径唯一：显式选择经既有 `SET permission_mode` 的仓储命令同时写 `mode_source='explicit'`；启动/恢复由 `defaultResidentLaunchOptions()` / `provider-models.service.ts` 产生的值写 `inherited`；迁移对已存在且非空的行写 `legacy`（或由读面推断，二选一并在 Evidence 写清）。
3. `api.providers.sessionActiveModel` 的读面把 `mode_source` 与 `permissionMode` 一起返回（形状扩展走 `server/shared/types/` 的共享定义，若被两个以上模块消费）；不得让前端靠猜。
4. 提供一次可审计的「遗留 `default` 修复」入口：对 `lifecycle_mode='resident'` 且 `mode_source='legacy'` 且 `permission_mode='default'` 的行，可由明确的写命令转为 `bypassPermissions`（或标注为待用户确认），不得在读取时静默覆盖——静默覆盖会破坏「显式 default 必须生效」的既有契约。
5. 不得新增 provider-id 分支；若该姿态规则要覆盖多个 provider，用 capability facet / 策略对象表达。

<!-- dedup-ref -->
- 与 `codebuddy-resident-apply-selection`（done）不同：那条解决「driver 不应用 mode」，本条解决「会话行的 mode 来源不可区分、遗留值会复活弹窗风暴」。
- 与 `codebuddy-live-mode-readback`（后端）不同：那条读运行态帧，本条管 DB 行的来源与恢复姿态。
- 与 `agy-permission-mode-effective`（done）同型但不同 provider，且本条不动 agy 行。
- 机制 grep：按 `mode_source`、`permission_mode=default` 遗留、`recordedPermissionMode` 在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/sessions.db.integration.test.ts` exit 0：新臂断言 fresh DB 带 `mode_source` 可空列；`ALTER TABLE sessions DROP COLUMN mode_source` 后跑迁移能补回列且已有行值不被改写（对照现有 `permission_mode` 升级臂的形状）。
- [x] 新服务判据（或 `server/modules/providers/tests/` 精确文件）exit 0：显式选择臂写 `permission_mode='default'` 且 `mode_source='explicit'`；继承臂写 `bypassPermissions` + `inherited`；迁移臂把既有非空行标为 `legacy`，并断言读面同时返回两个字段。
- [x] 遗留修复臂：构造 `resident` + `legacy` + `default` 行，调用明确写命令后 `permission_mode` 变为 `bypassPermissions` 且 `mode_source` 不再是 `legacy`；断言**读路径本身不修改任何行**（不静默覆盖）。
- [x] 回归臂：`provider-models.service` / `sessions.service` 的既有 `permissionMode` 读数不变，`codebuddy-resident-selection.test.ts` 与 `codebuddy-permission-bridge.test.ts` 全绿；`npm run typecheck` exit 0。
- [x] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿，oversize 基线不得无 RECORDED CHANGE 上调；无新 provider-id 分支。
- [x] 负控制：临时去掉写路径的 `mode_source='explicit'` 赋值，AC2 必须红；恢复后全绿并记录变异 diff。

## DoD

用真实 app 的隔离实例（私有 HOME 的 auth.db 副本）造两个 codebuddy resident 会话行：一个 `permission_mode=default, mode_source=legacy`，一个 `permission_mode=default, mode_source=explicit`；读 `GET sessionActiveModel` 回包、恢复页面后发一轮含 Bash 的 prompt，证明 legacy 行经修复入口后不再逐项审批（CLI 日志 `[tool-permission] ASK` 为 0），而 explicit 行仍真的弹一次审批（保留既有契约）。贴出 DB 前后行、API 回包、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条。

## Evidence

### 实现（commit `81ff2230a`）

- 迁移 `addSessionPermissionModeSourceColumn`：`ensureColumns` 增 `mode_source TEXT`，仅在本次真正加列时对 `permission_mode IS NOT NULL` 回填 `legacy`；65 条 NULL 行保持 NULL。
- 仓储：`setSessionPermissionMode(id, mode, source='explicit')` 同一条 UPDATE 双写；`inheritSessionPermissionMode` 仅 `WHERE permission_mode IS NULL`；`promoteLegacyResidentPermissionMode` 以 `resident + legacy + default` 三谓词为写闸。
- 服务：`readRecordedSessionSelection` 读回 `modeSource`（未知值读作 null，不猜）；`recordInheritedPermissionMode` 由 capability facet `residentPermissionMode` 取姿态（claude/codex/codebuddy=`bypassPermissions`，agy 不声明、不写行）；`repairLegacyResidentPermissionMode` 返回 before/after。
- 路由：`POST /api/providers/:provider/sessions/:sessionId/permission-mode-repair`（薄，404 走 `SESSION_NOT_FOUND`）。

### AC 读数（逐条）

- AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/sessions.db.integration.test.ts` → `tests 12 / pass 12 / fail 0`。新臂：fresh DB 有 `mode_source` 且未记录模式时为 NULL；DROP COLUMN 后重开迁移补回列，`rowCounts()` 与既有行逐字段不变，`[{session-mode-source-legacy, plan, legacy}, {session-mode-source-upgrade, NULL, NULL}]`。
- AC2/AC3：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-mode-source.test.ts` → `tests 4 / pass 4 / fail 0`。显式臂 default+explicit；继承臂 bypassPermissions+inherited 且不覆盖已记录模式；legacy 行经 `resolveSessionModel` 与 `defaultResidentLaunchOptions` 前后逐字段不变，修复后 bypassPermissions+explicit，per-run / explicit 行 `repaired:false` 不变；capability facet 与三个 driver 常量一致、agy 不声明。
- AC4：`codebuddy-resident-selection.test.ts` 6/6、`codebuddy-permission-bridge.test.ts` 12/12、`provider-models.service.test.ts` + `codex-provider-model-binding.test.ts` + `codex-model-provider-option.test.ts` 50/50、`provider.routes.test.ts` 10/10、`chat-permission-mode.test.ts` 6/6、`mcp-session-lifecycle.test.ts` + `mcp-session-reconfigure.test.ts` 22/22；`npm run typecheck` exit 0（client/server/scripts 三段）。
- AC5：`architecture-ratchet.test.ts` 6/6 绿——oversize 基线按 RECORDED CHANGE 刷新（`server/shared/tests/architecture-ratchet.baseline.json` 的 note 段落记录本任务 5 个文件与 fork 点 develop 既有读数）；`server-import-cycle-budget.test.ts` 在合并最新 develop 后全绿（见下节）。
- AC6 负控制：把仓储 UPDATE 的 `mode_source = ?` 赋值去掉（只写 `permission_mode`），`codebuddy-mode-source.test.ts` 显式臂红（`pass 3 / fail 1`，`modeSource` 读回 null）；恢复后 4/4 绿。变异 diff：`- SET permission_mode = ?, mode_source = ?` → `+ SET permission_mode = ?`，`.run(permissionMode, source, sessionId)` → `.run(permissionMode, sessionId)`。

### DoD（真实 app 隔离实例，端口 9709，私有 state dir `tmp/iso-mode-source`）

- 迁移在真实副本上运行：`GET /health` 回 `buildSha=81ff2230a…`。
- 造行（`POST /api/providers/sessions` 各一次，再 SQL 置为 resident）：
  - `a4a100a6-…`：`lifecycle_mode=resident, permission_mode=default, mode_source=legacy`
  - `e656c7fd-…`：`lifecycle_mode=resident, permission_mode=default, mode_source=explicit`
- `GET /api/providers/codebuddy/sessions/<id>/active-model` 回包（修复前）：legacy 行 `permissionMode:"default", modeSource:"legacy"`；explicit 行 `permissionMode:"default", modeSource:"explicit"`。
- `POST …/a4a100a6-…/permission-mode-repair` → `repaired:true, posture:"bypassPermissions", before:{permissionMode:"default",modeSource:"legacy",lifecycleMode:"resident"}, after:{permissionMode:"bypassPermissions",modeSource:"explicit",lifecycleMode:"resident"}`；explicit 行同调用 → `repaired:false` 且行不变。
- 恢复回放一轮含 Bash 的 prompt（真实 `codebuddy --acp` 2.190.0，`~/.codebuddy/logs/2026-12-11/project__bc0bfc4e….log` 原始行）：
  - legacy（已修复，回放 bypassPermissions）：`[BashTool] ready to execute | command="echo mode-source-legacy-repaired" | resolvedTimeout=120000ms | mode=foreground` —— 该 session `01a26353-aa8b-…` 全文 **0 条** `[tool-permission] ASK`。
  - explicit（回放 default）：`[tool-permission] ASK tool=Bash mode=default reason={"type":"default"} message="Approval required for Bash" command="echo mode-source-explicit-arm"` —— session `01a26353-ce7f-…` 恰 1 条，审批契约保留。
- 页面截图：`tmp/iso-mode-source/evidence/legacy-session.png`（恢复后的 legacy 会话，显示 Bash 命令与运行结果）；DB 前后行与 API 回包原文见 `tmp/iso-mode-source/evidence/run.log`。

### 2026-12-12 续做轮（exited-not-landed 后重入）

上一轮 fan-in 的 `suite: incomplete suite (585/585 files)` 根因是**过期合并**，不是本 delta 的代码：`suite-watchdog` 因 `claude-resident-permissions.test.ts` 的 control-plane 腿挂起而 silence-abort（该腿 `answerApproval` 返回 `FORBIDDEN`：`assertSessionAccess` 已要求会话行，而旧测试夹具不种行）。develop 的 `ed1654bff` / `d2c98edc0` 已经种好会话行并修正注释；本工作树此前的 merge 基（`b45f06ade`）早于这两个提交。合并最新 develop（merge commit `39426a2bf`）后该文件 2/2 绿，测试自身 270s 挂起消失。

- 合并冲突只落在 `server/shared/tests/architecture-ratchet.baseline.json`：按 REPO 规则做语义合并——note 取 develop 全文 + 追加本任务 RECORDED CHANGE 段落；条目以 develop 为基，本任务 5 个文件取本分支读数；`provider.routes.ts` 双侧都改（本任务 repair route + develop approval route），合并后实测 **1296**（HEAD 1277 / develop 1266），已按 RECORDED CHANGE 上调基线并在 note 里写明「union measures 1296」。
- AC5 重测：`architecture-ratchet.test.ts` → `tests 6 / pass 6 / fail 0`（含 AC1 真实树、AC3 五个维度的 +1 变异红、AC4 下调绿）；`server-import-cycle-budget.test.ts` → 全绿（manifest `extra=[]`；原先 develop 上的 dsh-settings 目录环已随 `list/dsh/` 重组消失，本 delta 未新增 import 边/环）。AC5 的两条腿均有真实读数，因此勾选。
- 兄弟形状 pin 随契约更新（syscall 级断言发现于合并后全量重跑）：`migrations-ensure-columns.test.ts` 的 `EXPECTED_SHAPE.sessions` 与 `DROPPED_COLUMNS.sessions` 增 `mode_source`（fresh/old DB 两条臂都断言补列与值不变）；`codebuddy-frontend.test.ts` 的 proposal §6 矩阵增 `residentPermissionMode: 'bypassPermissions'`。commit `a341f714e`。
- 合并后重跑读数：任务声明 scoped 文件 110/110 绿（含 `codebuddy-resident-selection` 6、`codebuddy-permission-bridge` 12、`provider-models.service`/`codex-*` 50、`provider.routes` 10、`chat-permission-mode` 6、`mcp-session-*` 22）；旧全量里曾红的 13 个文件按序重跑 61/61 绿（含 `claude-resident-permissions`、`dsh-permission-bridge`、`session-hosts/*`、`cloudpit-goal-exit-gate`、`server-import-cycle-budget`）；`dsh-real-app-acceptance` + `model-gateway-end-to-end` → `tests 9 / pass 8 / fail 0`（1 skipped，退出码 0）；`npm run typecheck` exit 0。
- `migrations-ensure-columns.test.ts` 4 文件合并跑：`tests 23 / pass 23 / fail 0`（含本任务 `codebuddy-mode-source` 4/4 与 `sessions.db.integration` 12/12）。

该轴仍暗,理由:本 delta 只加 DB 列/仓储命令/薄路由与 capability facet，不产生新的 archguard 包级 L_D/L_G 读数（无新包、无新环；import-cycle 在合并后 develop 上全绿）。

## Touches

- tasks/codebuddy-resident-mode-source.md (self)
- server/modules/database/migrations.ts
- server/modules/database/schema.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/tests/sessions.db.integration.test.ts
- server/modules/database/tests/migrations-ensure-columns.test.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/services/sessions.service.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/runtime/session-model-resolver.ts
- server/modules/providers/provider.routes.ts
- server/modules/providers/tests/codebuddy-mode-source.test.ts (new)
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/shared/types/provider-launch.ts
- server/shared/tests/architecture-ratchet.baseline.json (RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (new test file)

## Blocker

**2026-12-11T05:10:36.915Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: incomplete suite (585/585 files) — recovery unsupported for this suite entry (no --lane-count control): node; needs a code/config fix, see plugin/scripts/worker-fan-in.ts
- run_id：wk-prod-anchor
- session_id：6dd19c61-899c-4074-9ee2-c18daa16dea7
- 续做轮（2026-12-12）定位为过期合并，合并 develop `39426a2bf` 后挂起消失；见 Evidence 对应小节。