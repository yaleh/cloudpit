---
id: shared-instance-principal-capability-contract
title: MU-02 统一 Principal/Capability/Authorization Gate 契约与未分类默认拒绝棘轮
status: todo
labels:
  - shared-instance
  - security
parent: null
children: []
extra:
  milestone: MU-02
depends_on:
  - shared-instance-source-entry-inventory
goal_ac: AC-539
---
## Proposal

Shared Instance 的安全边界只能有一个判定入口。当前仓库的授权是“各入口各自判断”的形状：REST 依赖 `authenticateToken`，WS 在升级时验 token，MCP 有 scope 与 token 服务，terminal/proxy 又各自读取会话；没有任何统一的 Principal/Capability 词汇，也没有“未分类即拒绝”的默认值。若允许各路由自行比较角色，Reader 的写拒绝必然在某个入口漏掉。

本任务建立唯一的权限契约：Principal（userId/role/sessionId）、Capability（按语义分类，而非按 URL 或 provider）、Authorization Gate（未知能力/未知角色默认拒绝），以及一条默认拒绝棘轮：MU-01 的入口清单中任何条目若未映射到能力分类，棘轮红并点名。本任务不实现 REST/WS/MCP 的具体接线（由 MU-04/05/06 做），只提供契约、能力表、Gate 与棘轮。

## Plan

1. 新增 `server/modules/auth/authorization/authorization.contract.ts`：判别联合的 `Principal`（`role: owner|writer|reader`）与 `Capability`；`AuthorizationDecision` 三态（allow / deny / unclassified-deny），全部不可用布尔替代。
2. 新增 `capability-taxonomy.ts`：操作语义 → capability 的唯一表。Reader 白名单显式列出（项目/会话/历史 transcript/实时输出/必要元数据）；Writer 继承既有项目/会话/消息操作；Owner 追加 `account.manage`、`token.manage`、`role.manage`。未知操作返回 `{classified:false}`，Gate 必须拒绝。
3. 新增 `authorization-gate.ts`：`authorize(principal, capability, target)` 是唯一判定函数；未知 capability、未知 role、缺失 principal 一律 deny，错误码 `AUTHORIZATION_UNCLASSIFIED` / `AUTHORIZATION_DENIED`，并返回可审计原因。
4. 新增 `scripts/shared-instance/classification-ratchet.mjs --check`：以 MU-01 的 `docs/evidence/shared-instance/entry-inventory.json` 为输入，要求每个 entry 通过 entry id 或 family+semantics 映射到能力；未分类 → exit 1 并列出 id。`--self-test` 注入一条未分类入口，必须 exit 1。
5. 新增 `server/modules/auth/tests/shared-instance-default-deny.test.ts`：Gate 正负臂 + 棘轮正负臂；并断言 REST/WS/MCP 模块不出现旁路角色比较（grep/静态断言），确保“统一入口”不是文档口号。
6. 写 `docs/security/shared-instance-authorization-contract.md`：角色/能力矩阵、默认拒绝规则、新入口登记流程。

## AC

- [ ] AC1：`npx tsc --noEmit -p server/tsconfig.json` 退出 0；契约导出判别联合，未知 role 在类型与运行时都不能落成 allow。
- [ ] AC2：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-default-deny.test.ts` 退出 0；用例覆盖：Reader 仅白名单能力 allow、写能力 deny；Writer 既有写能力 allow、`account.manage` deny；Owner 全允许；未知 capability deny；缺失 principal deny；拒绝结果带稳定错误码。
- [ ] AC3：`node scripts/shared-instance/classification-ratchet.mjs --check` 在真实入口清单上退出 0；`--self-test` 注入未分类条目时退出 1 并点名该 id；正负臂都被 AC2 的测试实际调用。
- [ ] AC4：棘轮接入测试套件：`server/modules/auth/tests/shared-instance-default-deny.test.ts` 在 `npm test` 的服务端套件中被执行；未来新增 REST/WS/MCP/代理/文件/terminal/端口转发/隐式启动入口若未分类，套件红。
- [ ] AC5：统一入口：静态断言 REST/WS/MCP 模块不直接比较 `role`（只在 authorization 模块内出现）；能力判定只经 `authorize`，不存在第二份“Reader 白名单”。
- [ ] AC6：文件位于既有 `server/modules/auth/authorization/`，不新增顶层 `server/modules/*` 目录；`npx tsx --test server/shared/tests/server-import-cycle-budget.test.ts` 与 `npx tsx --test server/shared/tests/architecture-ratchet.test.ts` 退出 0。
- [ ] AC7：文档矩阵列出全部 role × capability；新增入口必须登记，否则棘轮红；不修改单用户默认模式（MU-12 验证）。

## DoD

- 真对象：Gate 被测试真实调用，棘轮在真实 JSON 与注入负控上都被实际执行；不是新增未被引用的契约文件。
- Reader 的写拒绝不是前端约定：任何入口若未登记能力，Gate 默认拒绝且棘轮红。
- 能力表与文档一致；后续 MU-04/05/06 只需接线，不再各自定义权限。

## Touches

- tasks/shared-instance-principal-capability-contract.md
- server/modules/auth/authorization/authorization.contract.ts (new)
- server/modules/auth/authorization/capability-taxonomy.ts (new)
- server/modules/auth/authorization/authorization-gate.ts (new)
- server/modules/auth/authorization/index.ts (new)
- server/modules/auth/tests/shared-instance-default-deny.test.ts (new)
- scripts/shared-instance/classification-ratchet.mjs (new)
- docs/security/shared-instance-authorization-contract.md (new)
