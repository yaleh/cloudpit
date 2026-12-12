---
id: codebuddy-shared-approval-broker
title: 三份 ACP 审批 broker 状态机收敛：codebuddy/agy/codex 共享
  pending/resolved/notifications 与 unattended/timeout 分支（后端）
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

本任务只改 `server/` 下后端代码与后端判据，遵循 `.agents/skills/backend-module-standards`（`server/modules/providers/shared/base/` 作共享能力归处、跨模块只经 `index.ts`、共享类型/接口落 `server/shared/`、约 260 行棘轮按关注点拆 sibling 并由 factory + 注入 seam 组合、状态必须归有显式生命周期方法的 class/factory owner、不得在 `providers/list/` 外新增 provider-id 分支、第二份结构相同的实现出现时就抽公共部分而不是等第三份）。无前端改动。

### 现场读数

三份 broker 共享同一 `server/modules/providers/shared/base/approval-requests.service.ts` 客户端协议，却各自重写了几乎相同的 per-session 状态机：

- `server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts`：`pendingBySession` / `resolvedBySession` / `notifications` / `rpcKeys` / `settles` 五个私有 Map/Set，`handlePermissionRequest` 的三分支（view_image_policy、unattended reject、attended wait）、`settleSession`/`settleAll`、`recordResolved`/`recordNotification`/`answer`。
- `server/modules/providers/list/agy/acp/agy-acp-permissions.ts`：同形的 pending / last writer / resolutions / notifications 与「unattended 同步拒绝、超时即拒绝」策略。
- `server/modules/providers/list/codex/host/codex-approval-broker.ts`：五类 server-request 的 method 表 + 同一套 per-session approval state 与「A server request is never left unanswered」策略。

三者的差异其实只有**协议表**（option ids / method table / JSON-RPC result 形状 / 无人值守话术）与**少量产品策略**（`autoAllowViewImage`、attention decision）；相同的是状态机与不挂起保证。`gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`（done）已指出 agy/codebuddy ACP transport 的同型分叉，本条是审批状态机这一层的对应收敛。风险在于：某一 provider 漏掉 `unattended`/`timeout` 分支时，只有那一份会挂起，且无跨 provider 判据能发现。

### 实现边界

1. 在 `server/modules/providers/shared/base/`（或 `server/shared/` 若确属跨模块通用能力）加一个 provider-neutral 的 approval broker owner：`createApprovalBroker(deps)` 工厂或一层深的 template-method 基类，持 pending/resolved/notifications/in-flight rpc keys 于私有字段，命令为 `handle` / `settleSession` / `settleAll` / `read*`，显式生命周期方法齐全；不得出现模块级 mutable binding。
2. 协议差异做成**策略对象**（option-id 映射 / method 表 / 结果形状 / decidedBy 分类 / 通知 code），由各 provider 传入注入 seam；不得在共享层写 `provider === 'codebuddy'` 之类分支，也不得用继承仅为复用代码（backend standards「Use inheritance and polymorphism deliberately」）。
3. 三个 provider 逐一改为使用共享 owner，保留各自已测的 wire 映射与产品策略（`allow_always`/三选项、agy 两选项、codex 五类 method、`autoAllowViewImage`）；`approval-requests.service.ts` 的客户端协议形状不得变，避免扰动 `chat-control` / MCP `approval_answer` 回归面。
4. 跨过约 260 行棘轮的文件按关注点拆 sibling，组合用 factory；共享定义落 `server/shared/`，不建模块本地 `types.ts`/`utils.ts`；若新增 leaf 目录，同改动登记 AC-394 的 import-cycle manifest 与 pin。

<!-- dedup-ref -->
- 与 `gap-routine-architecture-analysis-dup-agy-codebuddy-acp-transport-fork.md`（done）不同：那条是 ACP transport 分叉的架构读数；本条落地审批 broker 状态机的共享实现。
- 与 `codebuddy-provider-m3-permission-bridge`（done）、`agy-provider-m3-permission-bridge`（done）、`gap-ac438-codex-resident-approvals-broker`（done）不同：那三条各自建 provider 的 wire 映射与 broker；本条只抽公共状态机，不改各 provider 的协议语义。
- 与 `codebuddy-approval-storm-observability`（后端）不同：那条加计数/读面；本条做结构收敛。若两者都改 bridge，`depends_on` 或同批次串行化并在 Evidence 写清。
- 与 `codebuddy-permission-always-allow`（done）不同：那条贯通 `scope:'always'` 决策字段。
- 机制 grep：按 broker 状态机收敛 / 共享 approval owner 在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] 新增共享 owner 的精确判据（建议 `server/modules/providers/tests/shared-approval-broker.test.ts`）exit 0：断言 pending/resolved/notifications 只经 owner 命令写入、`settleSession`/`settleAll` 不挂起、重复 rpc id 不产生第二张卡、`unattended` 与 `timeout` 都有确定结局；负控制（临时删掉 timeout 分支）必须红并记录变异 diff。
- [x] 三 provider 回归臂：`codebuddy-permission-bridge.test.ts`、`agy-permission-bridge.test.ts`、`codex-resident-approvals.test.ts`、`mcp-approvals.test.ts`、`chat-control-wiring.test.ts` 全绿；各自已测的 optionId / method / result 形状与 `decidedBy` 分类逐字不变。
- [x] 策略对象臂：至少两个不同策略对象（如 agy 两选项 vs codebuddy 三选项）驱动同一个 owner，断言结果形状分别符合各自协议表，且共享层不含 provider-id 字面量（`grep` 静态断言）。
- [x] 静态门：`grep -rnE "provider ===? '" server --include=*.ts` 无新增命中；`architecture-ratchet.test.ts` 与 `server-import-cycle-budget.test.ts` 全绿（新 leaf 目录须登记 manifest/pin）；无模块级 mutable binding；约 260 行棘轮无无记录上调；`npm run typecheck` exit 0。
- [x] 收敛读数：在 Evidence 贴出三份 bridge 改动前后的行数/重复 Map 数对比，证明公共状态机确实只剩一份，而非又复制一份。

## DoD

真实 app 上分别建 codebuddy（切 `default` 模式）与 agy resident 会话，各触发一次工具审批并分别 allow/reject，再制造一次无人值守（断开浏览器）与一次超时；证明三者都给出确定结局、无挂起回合、页面无永久 Running 的工具行，且既有 `permission_request`/`permission_resolved` 帧与 CLI 日志形态不变。贴出 ACP 帧、CLI 日志原始行与页面截图。遵守 backend-module-standards 的「Verify the result」九条；仅单测绿不算完成。

## Evidence

- AC1（共享 owner 精确判据）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/shared-approval-broker.test.ts` → `tests 9 / pass 9 / fail 0`（duration_ms 2922.8）。
  - (a) connected=0 同步返回 deny、无 `permission_request` 卡、pending=0、`decidedBy=unattended`、`permission.unattended_refused` 通知 ×1；
  - (b) `approvalTimeoutMs=60` 的连接静默臂在 61.5 ms 内以 `decidedBy=timeout` 结束，共享账本 pending=0；
  - (c) resolve `{allow:true}` → `decidedBy=client`，回送该策略自己的 optionId；
  - (d) 同一 rpcKey 连发两次 → 卡 1 张、pending=1、答复 1 次、resolved 1 条；
  - (e) `settleSession` 只排空目标会话（另一会话 pending 仍为 1），`settleAll` 在 2 s 墙内排空两会话（Promise.race 未触发），各答复 1 次、`decidedBy=cancelled`；
  - 负控制（临时删掉 `classify()` 的 `decision === null` timeout 分支后重跑）：`✖ (b) a connected client that never answers times out as a refusal`，`TypeError: Cannot read properties of null (reading 'cancelled')`，其余 8 条仍绿；恢复后 9/9 绿。变异 diff：
    ```
    --- approval-broker.ts.orig
    +++ approval-broker.ts
    @@ -258,9 +258,6 @@
       private classify(decision: AnyRecord | null): { action: Action; decidedBy: string } {
    -    if (decision === null) {
    -      return { action: this.strategy.timeoutAction, decidedBy: 'timeout' };
    -    }
         if (decision.cancelled === true) {
    ```
- AC2（三 provider + 客户端回归臂，逐条实跑）：`codebuddy-permission-bridge.test.ts` 15/15（9666.3 ms）、`agy-permission-bridge.test.ts` 7/7（1389.0 ms）、`codex-resident-approvals.test.ts` 23/23（1954.9 ms）、`mcp-approvals.test.ts` 7/7（6728.0 ms）、`chat-control-wiring.test.ts` 4/4（4446.7 ms），均 `fail 0`。三份适配器的 optionId/method/result 形状函数逐字未动；codex 五类 method 表、agy 两选项、codebuddy 三选项与 `autoAllowViewImage` 全部由策略对象注入，回归臂按原断言读回原有帧与决策面。
- AC3（策略对象臂）：同一条 `createApprovalBroker` 由两个策略驱动 —— 两选项策略回送 `{outcome:{outcome:'selected',optionId:'yes-allow'}}`，三选项策略在 `scope:'always'` 下回送 `optionId:'always'`（test (f)）；test (g) 对 `approval-broker.ts` / `approval-broker.contract.ts` / `approval-broker-state.ts` 做静态断言：不含 `'claude'|'codex'|'cursor'|'opencode'|'agy'|'codebuddy'|'dsh'` 字面量，也不含 `provider === '…'` 分支。
- AC4（静态门）：
  - `grep -rnE "provider ===? '" server --include=*.ts | wc -l`：worktree 68，develop 68（无新增）。
  - `architecture-ratchet.test.ts` → `tests 6 / pass 6 / fail 0`（real scan files=1695；新文件不在 oversize/moduleMutableState 基线外）。
  - `server-import-cycle-budget.test.ts` → `tests 14 / pass 14 / fail 0`（未新增 leaf 目录，manifest/pin 无需登记）。
  - `npm run typecheck`（根 + server + scripts 三 tsconfig）exit 0。
  - 新增文件行数 327 / 143 / 140，均未越过 800 行 oversize 棘轮；状态机按「flow / state store / contract」三个关注点拆分 sibling；5 个 Map/Set 全在 state owner 的私有字段，无模块级 mutable binding。
- AC5（收敛读数）：

  | 文件 | 改前行数 | 改后行数 | 私有状态容器 改前→改后 |
  | --- | --- | --- | --- |
  | codebuddy-permission-bridge.ts | 619 | 433 | 5→0 |
  | agy-acp-permissions.ts | 454 | 270 | 5→0 |
  | codex-approval-broker.ts | 516 | 465 | 4→2（余下 sessionWriters/threadStatuses 为 provider 自有，不属审批状态机） |
  | 共享 owner（3 文件） | — | 327+143+140 | 5（唯一一份：pending/resolved/notifications/rpcKeys/settles） |

  重复的审批状态机容器合计 12（codebuddy 5 + agy 5 + codex 2）→ 5（共享 owner 一份）；wire 映射仍按 provider 各一份，符合「差异只是协议表」的边界。

## DoD 剩余（真实 app 审批验收）

2026-12-12 复核：本任务此前以单测/静态门证据翻 done，但 `## DoD` 要求真实 app 上的审批验收，且原文写明「仅单测绿不算完成」。该腿尚无证据，故任务已 `done → ready` 重开；本轮必须补齐：

- 真实 codebuddy resident 会话（切 `default` 模式）：各触发一次工具审批并分别 allow / reject，证明回合有确定结局、页面无永久 Running 工具行、`permission_request` / `permission_resolved` 帧与 CLI 日志形态不变。
- 真实 agy resident 会话：同样 allow / reject 各一次。
- 无人值守：断开浏览器触发一次，`decidedBy=unattended`、无挂起回合。
- 超时：制造一次静默不答复，`decidedBy=timeout`、无挂起回合。
- 产物提交到 `docs/evidence/codebuddy-shared-approval-broker/`：ACP 双向帧、CLI 审批日志原始行、页面截图；在 Evidence 贴出路径与逐条读数。
- 若环境无法满足，如实记录 not-evaluated 并停在 needs-human；⚠️ 不得再次以单测绿翻 done。

## DoD 真实 app 验收证据（2026-12-12 实跑，`docs/evidence/codebuddy-shared-approval-broker/`）

隔离实例（本 worktree 的 `dist`/`dist-server`，私有 HOME/DB/端口，`residentRestore=false`，health `buildSha == git HEAD == 657209a1b`）驱动真实 `codebuddy 2.190.0` 与真实 `agy 1.5.29`（gateway profile `tokyo-alpha`，`v4.1flash`）。ACP 双向字节由 PATH wrapper 记录（`acp-codebuddy.log` / `acp-agy.log`）；浏览器走标准登录表单 + composer + 审批卡；客户端帧记录在 `ws-frames.jsonl`。复跑命令：`PROBE_APPROVAL_TIMEOUT_MS=12000 node docs/evidence/codebuddy-shared-approval-broker/probe.mjs`（`readings.json.pass=true`）。

| 腿 | 读数 |
| --- | --- |
| CB-ALLOW（codebuddy，切 `Default Mode`，点 Allow once） | Bash 行执行（卡状态 `completed`，transcript 含 marker，`tool_result` 帧 ×1）；digest `client=1, pending=0` |
| CB-REJECT（codebuddy，点 Deny） | `Permission denied for tool: Bash` 行，卡状态 `error`，行 549 ms 内结束；下一回合仍正常回答；digest `client=2, pending=0` |
| CB-UNATTENDED（回合进行中关闭页面，0 浏览器） | digest `unattended=1, pending=0`；无挂起请求；工具卡 `error`；无 Running 行 |
| CB-TIMEOUT（保持连接但静默不答） | `permission_cancelled` 帧 `reason=timeout`（12.7 s）；digest `timeout=1, pending=0`；工具卡 `error`（拒绝行照常送达） |
| AGY-ALLOW（agy / tokyo-alpha / v4.1flash，点 Allow once） | `run_command` 执行：transcript 显示 `Command output: AGY_SHARED_ALLOW_…` + `Exit code: 0`；回合 `complete`；刷新后行 `running=false`、无 Running 标签 |
| AGY-REJECT（agy，点 Deny） | `run_command` 行渲染 **Error** + `permission check failed … user denied permission`；回合 `complete`；下一回合仍正常回答；刷新后 `running=false`、4× Error、无 Running 标签 |

codebuddy 最终 digest（`GET /api/providers/codebuddy/approvals?sessionId=…`）：`pending=0, decided=4, decidedBy={client:2, unattended:1, timeout:1, cancelled:0, view_image_policy:0}`。
ACP：codebuddy `session/request_permission` 4 次、4 次 selected 回复（allow optionId ×1、reject optionId ×3、cancelled ×0）；agy 2 次、2 次 selected（allow ×1、deny ×1、cancelled ×0）。`permission_request`/`permission_resolved` 帧形态与 CLI 日志形态未变（逐腿帧计数在 `readings.json.frames`）。

诚实披露（不属于本任务机制、未在本任务修复）：agy 实时 transcript 把同一 `toolCallId` 的 `pending`/`in_progress`/terminal 更新折叠成多行，非终态行带 `Running` 徽标（`09-agy-allow-ran.png`、`readings.json.legs.agyAllow.statusBadges`）；工具自身结果是终态（`Command output` + `Exit code: 0`），刷新后历史 transcript 为一行且无 Running 标签（`09b-agy-allow-after-reload.png`）。ACP 证据（同一 `toolCallId`、1 个 terminal `completed`、1 个 selected allow 回复）表明这是 transcript 折叠重复行，不是未答复的审批；该问题属 agy tool-update normalizer + transcript grouping 的独立缺陷，应另立任务，未在本任务中改前端/规范器。

产物：`probe.mjs`、`readings.json`、`acp-codebuddy.log`、`acp-agy.log`、`ws-frames.jsonl`、`server-log.txt`、`01…11-*.png`（含 `09b`/`10b` 刷新后读数）、`README.md`。

## Touches

- tasks/codebuddy-shared-approval-broker.md (self)
- server/modules/providers/shared/base/approval-broker.ts (new)（新增具名 approval broker owner）
- server/modules/providers/shared/base/approval-broker.contract.ts (new)（策略对象与记录形状）
- server/modules/providers/shared/base/approval-broker-state.ts (new)（状态 map 生命周期 owner）
- server/modules/providers/list/codebuddy/acp/codebuddy-permission-bridge.ts
- server/modules/providers/list/agy/acp/agy-acp-permissions.ts
- server/modules/providers/list/codex/host/codex-approval-broker.ts
- server/shared/types.ts (仅当形状被两个以上模块消费)
- server/shared/types/interfaces.ts (仅当形状被两个以上模块消费)
- server/modules/providers/tests/shared-approval-broker.test.ts (new，或既有精确文件)
- server/shared/tests/server-import-cycle-budget.baseline.json (若新增 leaf 目录)
- server/shared/tests/architecture-ratchet.baseline.json (若需 RECORDED CHANGE)
- scripts/suite-duration-baseline.tsv (若新增测试文件)
- docs/evidence/codebuddy-shared-approval-broker/ (new)
- docs/evidence/codebuddy-shared-approval-broker/probe.mjs (new)
- docs/evidence/codebuddy-shared-approval-broker/readings.json (new)
- docs/evidence/codebuddy-shared-approval-broker/README.md (new)

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只在既有的 providers/shared/base 与 providers/list/<provider> 目录内收敛审批状态机并新增同目录 sibling 文件，未新增模块目录或跨目录边（architecture-ratchet 与 server-import-cycle-budget 判据全绿），L_D/L_G 两轴没有新的量化读数。