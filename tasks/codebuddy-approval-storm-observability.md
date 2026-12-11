---
id: codebuddy-approval-storm-observability
title: 显式 Ask 模式下审批卡片风暴的后端可观测性：按会话汇总 pending/decided 与 decidedBy，并产出可读读数（后端）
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

本任务只改 `server/` 下后端代码，遵循 `.agents/skills/backend-module-standards`（`server/modules/providers/shared/base/` 与 `server/modules/providers/list/codebuddy/` 的分层、跨模块只经 `index.ts`、共享类型落 `server/shared/`、路由保持薄、约 260 行棘轮、状态归生命周期 owner、不得在 `providers/list/` 之外新增 provider-id 分支）。前端卡片动作由 `codebuddy-approval-quick-exit` 承接，本任务不改 `src/`。

### 现场读数

- 12-10 事故（`~/.codebuddy/logs/2026-12-10/claudecodeui__ced28c2c….log`，pid 3021233）：23 次 `[tool-permission] ASK … mode=default`、22 次 `Approval dialog shown`。用户只在 UI 上看到一张接一张的卡，无法归因。
- `server/modules/providers/shared/base/approval-requests.service.ts:124-132` 的 `ApprovalRequestsService` 已是有生命周期 owner 的类，持 `pending`、`held`、有界 `decisions` ledger；`:272-283` 发 `permission_resolved`，`:200` 起是 `requestClientToolDecision` 的 bounded wait。
- `codebuddy-permission-bridge.ts` 自己另持 `pendingBySession` / `resolvedBySession` / `notifications`，并给每次无人值守拒绝发 `permission.unattended_refused` 通知（`:349-359`），`decidedBy` 枚举有 `client|unattended|timeout|cancelled|view_image_policy`（`:192`）。
- `codebuddy-permission-always-allow`（done）已把 `allow_always` 的会话级白名单测成 measured，但只对「同一工具」生效；一次多工具/多命令的轮次仍会逐项弹卡。当前没有按会话汇总的 pending/decided 计数、没有 `decidedBy` 分布读数、审计只有通知没有可查询读数。

### 实现边界

1. 在 `ApprovalRequestsService`（或 codebuddy bridge 的 session owner，二选一并写明）加按 `sessionId` 的计数读数：pending 数、decided 数、按 `decidedBy` 分组的计数、最近一次决策时间；状态必须是 owner 的私有字段，只经显式命令/读取方法暴露，不得新增模块级 mutable binding；计数用有界结构，不无界增长。
2. 提供一条可读出口：`GET /api/providers/codebuddy/approvals`（或同名 facet/服务读数，路由按 backend standards 只做解析/校验/调服务/翻译响应），返回每会话汇总；不改既有 `permission_request`/`permission_resolved` 帧形状，避免扰动 Claude/agy/Codex 的回归面。
3. 可选但需写清：在 `permission_resolved` 同族追加 `approval_digest` 状态帧给前端实时读数；若加帧，形状放 `server/shared/types/` 并与前端任务约定 TypeSync。
4. 无人值守/超时/客户端/取消四种结局都要进计数；`autoAllowViewImage` 的 `view_image_policy` 单独成类，不得混进 `client`。
5. 不得新增 provider-id 分支；若汇总要覆盖多个 provider，用 capability facet / 策略对象表达。约 260 行棘轮处按关注点拆 sibling 文件并由 factory + 注入 seam 组合。

<!-- dedup-ref -->
- 与 `codebuddy-permission-always-allow`（done）不同：那条贯通 `scope:'always'` 并测真实白名单效果；本条做计数/归因读数，不改变决策语义。
- 与 `codebuddy-permission-bridge`（M3，done）不同：M3 建三选项映射与无人值守拒绝；本条在其之上加汇总与可查询出口。
- 与 `codebuddy-approval-quick-exit`（前端）互补：本条产出读数，那条在卡片上用读数和快捷动作；两者无 Touches 交集。
- 与 `gap-ac390-resident-reconcile-observability`（ready）不同：那条是 resident 对账/幽灵 run，不是权限审批计数。
- 机制 grep：按审批计数 / `decidedBy` 汇总 / `approval_digest` 在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts` exit 0：新增臂在同一 `appSessionId` 上依次跑 `client` allow、`unattended` reject、`timeout` reject、`cancelled`，断言汇总读数中 pending 归零、decided 计数与 `decidedBy` 分组逐字相符。
- [ ] 隔离臂：两个不同 `appSessionId` 的计数不串；`view_image_policy` 单独成类不并入 `client`；有界结构在超过上限后不无限增长（对照 `MAX_REMEMBERED_APPROVALS` 的形状）。
- [ ] 读面臂：新增路由/服务判据（可放 `server/modules/providers/tests/provider.routes.test.ts` 或精确新文件）exit 0，断言 `{success:true,data:{…}}` 形状、按会话返回、无读数时为空结构而非报错；路由只解析/调用/翻译（backend standards「Keep routes thin」）。
- [ ] 回归臂：`agy-permission-bridge`、`agy-permission-mode`、`codex-resident-approvals`、`claude-resident-permissions`、`mcp-approvals`、`chat-control-wiring` 全绿；既有 `permission_request`/`permission_resolved` 帧形状不变；`npm run typecheck` exit 0。
- [ ] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；无新 provider-id 分支；oversize 基线无 RECORDED CHANGE 不得上调。
- [ ] 负控制：临时去掉 `decidedBy` 记录的写路径，AC1 必须红；恢复后全绿并记录变异 diff。

## DoD

真实 codebuddy 2.190.0 + 真实 app 的隔离实例：把模式切到 `default`（Ask），发一条会触发多次不同 Bash/Write 工具调用的 prompt，边答边读新增读面，证明 pending/decided 与 `decidedBy` 随每张卡同步变化、轮次结束后 pending=0；再制造一次无人值守（断开浏览器）与一次超时，证明两者分别落到 `unattended` / `timeout` 而不是混成 `client`。贴出读面 JSON、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条。

## Touches

- tasks/codebuddy-approval-storm-observability.md (self)
- server/modules/providers/shared/base/approval-requests.service.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/services/provider-approvals.service.ts (new)（新增 approvals 读数服务，具名）
- server/modules/providers/provider.routes.ts (仅薄路由)
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/provider.routes.test.ts (或精确新文件)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)