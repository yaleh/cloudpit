---
id: shared-instance-approval-attribution-ledger
title: MU-09 审批/操作归属独立账本：append-only、按 Principal 归属、审批幂等且不改原生 transcript
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-09
depends_on:
  - shared-instance-principal-capability-contract
  - shared-instance-local-accounts-auth-revoke
goal_ac: AC-537
---
## Proposal

审批归属目前混在聊天/运行控制里：`server/modules/websocket/services/dispatch/chat-control.service.ts` 处理运行控制与结算，但没有“谁批准了哪个动作”的独立账本；多用户并发时同一动作可能被两个 Principal 重复批准，事后只能从 transcript 猜。用户要求操作可追溯、审批不重复，且不能修改原生 transcript（provider 历史是唯一历史源）。

本任务新增独立 append-only 授权/审批账本：记录 actor、role、capability、target、result、timestamp；以 `(runId, actionId)` 作为审批幂等键，第二次批准返回 already-decided 且不新增 approved 行；账本与 provider transcript 完全分离，审批不写 transcript。依赖 MU-02 的 Principal 与 MU-03 的账号角色。

## Plan

1. `authorization-ledger.contract.ts`：事件类型（authorization.allow/deny、approval.requested/approved/rejected/duplicate、account.change、revocation）、必填字段与稳定 result 词汇。
2. `server/modules/database/repositories/auth/authorization-ledger.ts`：独立表/存储，首次使用时 `CREATE TABLE IF NOT EXISTS`；只允许 INSERT，UPDATE/DELETE 由触发器或 API 层拒绝；不写 secret/密码/token 原文。
3. `authorization-ledger.service.ts`：append(event)、query(filters)、approval decide 幂等键；时间戳服务端生成；拒绝重复批准时记录 duplicate 结果但 approved 计数不变。
4. 接线：MU-02 Gate 的 allow/deny、MU-04/05/06 的入口拒绝、`chat-control.service.ts` 的审批结算都写账本；审批路径不写 provider transcript，不改原生历史。
5. 测试 `shared-instance-audit.test.ts`：两条批准并发 → 恰好一条 approved；重复批准返回 already-decided；每个拒绝/允许有 actor/role/capability/target/result/timestamp；UPDATE/DELETE 被拒；transcript 文件哈希前后不变；账本不含 secret；查询按 actor/target 可复现。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-audit.test.ts` 退出 0；覆盖 allow/deny/approve/duplicate/revocation 事件字段完整、时间戳可排序。
- [ ] AC2：审批幂等：同一 `(runId, actionId)` 并发两次批准只有一条 `approved`；第二次返回 already-decided 且不产生第二条 approved；不同 Principal 也不能重复批准同一动作。
- [ ] AC3：账本独立且 append-only：UPDATE/DELETE 被拒绝；重启后记录仍在；查询可复现；不包含密码、token、cookie 或 provider secret。
- [ ] AC4：不改原生 transcript：审批前后 provider transcript 文件/数据库行的哈希一致；账本写入不进入 provider 历史。
- [ ] AC5：接线真实：MU-02 Gate 的拒绝、MU-04/05/06 的入口拒绝与 `chat-control.service.ts` 的审批都实际写账本；测试断言事件来源，不是孤立服务单测。
- [ ] AC6：`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`；不新增顶层模块目录。

## DoD

- 真对象：账本被真实授权/审批路径写入并可查询；并发重复批准有真实读数。
- 审批归属到具体 Principal；原生 transcript 字节不变。
- 事件不含 secret；append-only 由机制保证，不是文档约定。

## Touches

- tasks/shared-instance-approval-attribution-ledger.md
- server/modules/auth/authorization/authorization-ledger.contract.ts (new)
- server/modules/auth/authorization/authorization-ledger.service.ts (new)
- server/modules/auth/authorization/index.ts
- server/modules/database/repositories/auth/authorization-ledger.ts (new)
- server/modules/websocket/services/dispatch/chat-control.service.ts
- server/modules/auth/tests/shared-instance-audit.test.ts (new)
