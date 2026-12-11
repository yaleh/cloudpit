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

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/database/tests/sessions.db.integration.test.ts` exit 0：新臂断言 fresh DB 带 `mode_source` 可空列；`ALTER TABLE sessions DROP COLUMN mode_source` 后跑迁移能补回列且已有行值不被改写（对照现有 `permission_mode` 升级臂的形状）。
- [ ] 新服务判据（或 `server/modules/providers/tests/` 精确文件）exit 0：显式选择臂写 `permission_mode='default'` 且 `mode_source='explicit'`；继承臂写 `bypassPermissions` + `inherited`；迁移臂把既有非空行标为 `legacy`，并断言读面同时返回两个字段。
- [ ] 遗留修复臂：构造 `resident` + `legacy` + `default` 行，调用明确写命令后 `permission_mode` 变为 `bypassPermissions` 且 `mode_source` 不再是 `legacy`；断言**读路径本身不修改任何行**（不静默覆盖）。
- [ ] 回归臂：`provider-models.service` / `sessions.service` 的既有 `permissionMode` 读数不变，`codebuddy-resident-selection.test.ts` 与 `codebuddy-permission-bridge.test.ts` 全绿；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿，oversize 基线不得无 RECORDED CHANGE 上调；无新 provider-id 分支。
- [ ] 负控制：临时去掉写路径的 `mode_source='explicit'` 赋值，AC2 必须红；恢复后全绿并记录变异 diff。

## DoD

用真实 app 的隔离实例（私有 HOME 的 auth.db 副本）造两个 codebuddy resident 会话行：一个 `permission_mode=default, mode_source=legacy`，一个 `permission_mode=default, mode_source=explicit`；读 `GET sessionActiveModel` 回包、恢复页面后发一轮含 Bash 的 prompt，证明 legacy 行经修复入口后不再逐项审批（CLI 日志 `[tool-permission] ASK` 为 0），而 explicit 行仍真的弹一次审批（保留既有契约）。贴出 DB 前后行、API 回包、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条。

## Touches

- tasks/codebuddy-resident-mode-source.md (self)
- server/modules/database/migrations.ts
- server/modules/database/schema.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/tests/sessions.db.integration.test.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/services/sessions.service.ts
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)