---
id: shared-instance-concurrency-verification
title: MU-10 并发验证：三角色并发消息不丢不重、审批恰好一次、撤权竞态无越权，产出可复跑证据
status: todo
labels:
  - shared-instance
  - security
  - verification
parent: null
children: []
extra:
  milestone: MU-10
depends_on:
  - shared-instance-approval-attribution-ledger
  - shared-instance-rest-authorization
  - shared-instance-ws-authorization-live-revoke
goal_ac: AC-536
---
## Proposal

单用户时代的并发假设在多用户下会失效：同一时刻 Reader/Writer/Owner 可能同时发消息、同一动作被两人同时批准、Owner 在别人写操作进行中撤权。没有并发读数时，“不丢消息、不重复审批、撤权竞态安全”只是设计声明。MU-09 已提供幂等账本，MU-04/05 已提供服务端拒绝；本任务用真实服务器与三 Principal 做并发验证，产出一份可复跑的证据。

本任务不实现新权限逻辑，只做并发驱动、竞态观测与读数；发现缺口时以任务形式回报，不在本任务内放宽安全边界。

## Plan

1. `scripts/shared-instance/concurrency-harness.mjs`：启动隔离测试实例（临时数据目录/端口），创建 Owner/Reader/Writer，三路并发执行：每用户 N 条消息、同一审批动作两 Principal 同时批准、Owner 在 Writer 写操作中途撤权。
2. 断言消息：每个客户端消息恰好持久化一次（按 clientMessageId 唯一），无丢失、无重复；每用户消息顺序与发送顺序一致。
3. 断言审批：同一 `(runId, actionId)` 只有一条 approved；重复方收到 already-decided；账本 approved 计数为 1。
4. 断言撤权竞态：撤权后已进入 handler 的写不得落库；后续消息/请求全部 403/关闭；无越权写入；账本记录 revocation 与拒绝。
5. 输出 `docs/evidence/shared-instance/concurrency.json`：参与者、消息计数、重复计数、审批计数、撤权结果、时间戳与服务端版本；重复运行 3 次计数一致。
6. `shared-instance-concurrency.test.ts` 调用 harness 的核心断言，确保该读数进入服务端测试套件。

## AC

- [ ] AC1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-concurrency.test.ts` 退出 0；真实 HTTP/WS 路径驱动三角色并发，不使用纯内存假实现替代目标机制。
- [ ] AC2：消息：每用户发送 N 条（N≥10），持久化恰好 N 条、clientMessageId 无重复、无缺失；每用户顺序一致；证据 JSON 计数可复现。
- [ ] AC3：审批：同一动作两 Principal 并发批准，approved 恰好 1 条，另一请求返回 already-decided，账本无第二条 approved。
- [ ] AC4：撤权竞态：Owner 在写操作中途撤权后，未落库的写被拒、已提交的写有明确归属，后续请求/socket 全部失效；无越权副作用。
- [ ] AC5：重复运行 3 次，JSON 中的关键计数一致（允许时间戳不同）；`node scripts/shared-instance/concurrency-harness.mjs` 自身退出 0 并可复跑。
- [ ] AC6：`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`git diff --name-only develop...HEAD` 只列 `## Touches`；不放宽任何 Gate 或棘轮。

## DoD

- 真对象：真实服务器 + 三 Principal + 并发消息/审批/撤权，不是单线程顺序测试。
- 证据 JSON 由 harness 生成并可复跑；不丢消息、不重复审批、撤权竞态安全都有真实读数。
- 发现的缺口以独立任务/证据回报，不以调低断言收场。

## Touches

- tasks/shared-instance-concurrency-verification.md
- scripts/shared-instance/concurrency-harness.mjs (new)
- server/modules/auth/tests/shared-instance-concurrency.test.ts (new)
- docs/evidence/shared-instance/concurrency.json (new)
