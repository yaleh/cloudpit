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

**实现选择（写明二选一）**：计数 owner 选 **codebuddy bridge 的 session owner**（`CodebuddyPermissionBridge`），因为五个 `decidedBy` 分渠道里 `unattended`/`view_image_policy` 在 bridge 内同步结算、从不进入共享 `ApprovalRequestsService` 的等待，只有 bridge 看得到全部五类。digest 的形状与纯汇总函数拆到 sibling `server/modules/providers/shared/base/approval-digest.ts`，bridge 只暴露 `approvalDigestFor()` / `approvalDigests()`；读出口是新的 `provider-approvals.service.ts` + 薄路由。**未加 `approval_digest` 帧**（可选项）：避免扰动既有帧形状，前端任务走 HTTP 读数即可。provider 分发用结构化 capability facet（`hostDriver.permissions.approvalDigests()`），无 provider-id 分支。

<!-- dedup-ref -->
- 与 `codebuddy-permission-always-allow`（done）不同：那条贯通 `scope:'always'` 并测真实白名单效果；本条做计数/归因读数，不改变决策语义。
- 与 `codebuddy-permission-bridge`（M3，done）不同：M3 建三选项映射与无人值守拒绝；本条在其之上加汇总与可查询出口。
- 与 `codebuddy-approval-quick-exit`（前端）互补：本条产出读数，那条在卡片上用读数和快捷动作；两者无 Touches 交集。
- 与 `gap-ac390-resident-reconcile-observability`（ready）不同：那条是 resident 对账/幽灵 run，不是权限审批计数。
- 机制 grep：按审批计数 / `decidedBy` 汇总 / `approval_digest` 在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts` exit 0：新增臂在同一 `appSessionId` 上依次跑 `client` allow、`unattended` reject、`timeout` reject、`cancelled`，断言汇总读数中 pending 归零、decided 计数与 `decidedBy` 分组逐字相符。
- [x] 隔离臂：两个不同 `appSessionId` 的计数不串；`view_image_policy` 单独成类不并入 `client`；有界结构在超过上限后不无限增长（对照 `MAX_REMEMBERED_APPROVALS` 的形状）。
- [x] 读面臂：新增路由/服务判据（可放 `server/modules/providers/tests/provider.routes.test.ts` 或精确新文件）exit 0，断言 `{success:true,data:{…}}` 形状、按会话返回、无读数时为空结构而非报错；路由只解析/调用/翻译（backend standards「Keep routes thin」）。
- [x] 回归臂：`agy-permission-bridge`、`agy-permission-mode`、`codex-resident-approvals`、`claude-resident-permissions`、`mcp-approvals`、`chat-control-wiring` 全绿；既有 `permission_request`/`permission_resolved` 帧形状不变；`npm run typecheck` exit 0。
- [x] 静态门：`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿；无新 provider-id 分支；oversize 基线无 RECORDED CHANGE 不得上调。
- [x] 负控制：临时去掉 `decidedBy` 记录的写路径，AC1 必须红；恢复后全绿并记录变异 diff。

## DoD

真实 codebuddy 2.190.0 + 真实 app 的隔离实例：把模式切到 `default`（Ask），发一条会触发多次不同 Bash/Write 工具调用的 prompt，边答边读新增读面，证明 pending/decided 与 `decidedBy` 随每张卡同步变化、轮次结束后 pending=0；再制造一次无人值守（断开浏览器）与一次超时，证明两者分别落到 `unattended` / `timeout` 而不是混成 `client`。贴出读面 JSON、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条。

## Evidence

- AC1/AC2（bridge 判据）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-permission-bridge.test.ts` → `tests 15 / pass 15 / fail 0`。新增 `(l)` 在同一 `appSessionId` 上按 client allow → unattended reject → timeout reject → cancelled 顺序结算，断言 `pending=0`、`decided=4`、`decidedBy={client:1,unattended:1,timeout:1,cancelled:1,view_image_policy:0}`；`(m)` 用两个 `appSessionId` 断言计数不串、`view_image_policy` 独立成类、未活动会话读全零；`(n)` 以 `maxRecordedResolutions=2` 跑三次结算，断言 retained=2 不再是 3（有界）。
- AC3（读面判据）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider.routes.test.ts` → `tests 11 / pass 11 / fail 0`。新增臂断言 `{success:true,data:{sessions:[...]}}`、`?sessionId=` 收窄、未见会话返回 `sessions: []`、无 facet 的 provider 返回 `sessions: []` 而非报错。
- AC4（回归臂）：`agy-permission-bridge`、`agy-permission-mode`、`codex-resident-approvals`、`claude-resident-permissions`、`mcp-approvals`、`chat-control-wiring` 六个文件同进程跑 → `tests 50 / pass 50 / fail 0`；`npm run typecheck`（根 + server + scripts 三个 tsconfig）exit 0。既有 `permission_request`/`permission_resolved` 帧形状未改（只新增读取方法，未动 `requestClientToolDecision`）。
- AC5（静态门）：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts` → `tests 20 / pass 20 / fail 0`。`provider.routes.ts` 1247→1266，已在 `architecture-ratchet.baseline.json` 的 note 中写 RECORDED CHANGE；`sccs=[]`、无新目录；新增串为结构化 facet，无 provider-id 分支。
- AC6（负控制）：临时从 `CodebuddyPermissionBridge.recordResolved` 的对象写路径删除 `decidedBy,` 行后重跑 `(l)` → 红：`AssertionError: a silent connected client must settle as timeout, not client / actual: undefined / expected: 'timeout'`。变异 diff 即该对象少一行：
  `-      decidedBy,`
  恢复（`git checkout -- codebuddy-permission-bridge.ts`）后同一判据 `pass 1 / fail 0`。
- ADR-007：该轴仍暗,理由:本任务只新增 provider 内的有界审批汇总读数与一条薄路由，未新增模块目录或依赖环；architecture-ratchet 与 server-import-cycle-budget 实测全绿（oversize 仅一条已记录的 RECORDED CHANGE、sccs=[]），无新的 L_D/L_G 量化读数。
- DoD 诚实状态：本 worker 会话只完成并逐条验证 AC1–AC6（上述命令与读数）；DoD 要求的「真实 codebuddy 2.190.0 + 真实 app 隔离实例 + 浏览器截图」未在本会话执行，读面 JSON 与页面截图待补。

## Touches

- tasks/codebuddy-approval-storm-observability.md (self)
- server/modules/providers/shared/base/approval-requests.service.ts
- server/modules/providers/shared/base/approval-digest.ts (new)
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/services/provider-approvals.service.ts (new)（新增 approvals 读数服务，具名）
- server/modules/providers/provider.routes.ts (仅薄路由)
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/provider.routes.test.ts (或精确新文件)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)
