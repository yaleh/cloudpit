---
id: gap-shared-instance-ws-gate-production-wiring
title: Shared-instance WebSocket gate is not wired into the production composition
status: ready
labels:
  - gap
  - shared-instance
  - security
  - auth
parent: null
children: []
extra: {}
---
## Proposal

MU-11（独立安全审计，GOAL-067）在生产组合根上发现旁路：MU-05 的 WebSocket 授权 gate 只存在于模块与判据中，生产装配从未实例化它。`server/websocket-wiring.ts` 的 `verifyClient` 只提供 `isPlatform` + `authenticateWebSocket`，`chat` 依赖包也没有 `sharedInstance`；因此 `/ws`、`/shell`、`/plugin-ws/`、`/voice-realtime` 在 shared-instance 模式下仍走 legacy JWT：共享实例的 Reader cookie 无法完成升级（Reader 实时输出不可用），而持有 legacy JWT 的账户在被降权为 Reader 后仍保留 WS 写帧、terminal 与 port-forward 权限。REST / MCP / file / proxy 面的 gate 已生产装配并有负控；WS 面是唯一未接线的入口族。

## Plan

1. 让 REST 与 WS 共用同一组 `accounts` / `sessions` / `tokens` 服务实例（从 `mountSharedInstanceRestGate` 返回的 wiring 或抽出的共享组合函数取得），避免第二个账户视图。
2. 在 `isSharedInstanceEnabled()` 为真时构建 `createWsGate({ resolvePrincipal: createWebSocketAuthorizer({sessions, tokens}), registerConnection: accounts.registerConnection })`，并把它同时注入 `chat.sharedInstance` 与 `verifyClient.authorizeSharedInstance`。
3. 新增判据驱动真实的 `createWebsocketComposition`（而不是手工拼 seam）：Reader cookie 升级成功并收到实时帧；Reader 写帧 `AUTHORIZATION_DENIED`；降权后下一帧按新角色判定；禁用/吊销关闭 socket（4001）；单用户模式（未设置 `SHARED_INSTANCE`）行为不变。
4. 复跑 MU-11 的 `security-audit.mjs --check`：`ws-gate-wiring` 读数从“no production reference”变为“production reference(s)”，F1 关闭。

## AC

- [x] 新判据 `server/modules/websocket/tests/shared-instance-wiring.test.ts` 退出 0：真实 `createWebsocketComposition` 在 `SHARED_INSTANCE=1` 下把 gate 注入升级与帧分发，在未设置时完全不注入。
- [x] `git grep -nE 'authorizeSharedInstance|createWsGate' -- server/websocket-wiring.ts server/index.ts` 非空（生产引用存在）。
- [x] Reader cookie 升级成功并收到 live 输出；`chat.send` 被 `AUTHORIZATION_DENIED` 拒绝且 control/runtime 计数为 0。
- [x] 降权/禁用后的旧 JWT 与旧 cookie 在 WS 上不再保留写权限；Owner 吊销后在线 socket 以 4001 关闭，新升级 401。
- [x] `/shell`、`/plugin-ws/`、`/voice-realtime` 的升级在 shared-instance 模式下同样经 Principal 判定，未认证/无权限拒绝。
- [x] 单用户模式（`SHARED_INSTANCE` 未设置）WS 行为与现状逐字一致；既有 websocket 测试无回归。
- [x] `node scripts/shared-instance/security-audit.mjs --check` 退出 0，`ws-gate-wiring` 为 production reference(s)，F1 可在审计中翻为 fixed。

## DoD

真实服务器组合根在 shared-instance 模式下启动后：(a) Reader 只能读 WS 流，任何写帧在业务 seam 前被拒；(b) 降权/禁用立即作用于已连接与新建 socket；(c) `/shell`/`/plugin-ws/`/`/voice-realtime` 不再是绕过路径；(d) 单用户安装行为不变；(e) MU-11 审计复跑读数从 F1 变为无旁路。

## Evidence

实现提交 `9658aa188 fix(security): wire the shared-instance WebSocket gate into the production composition`（分支 `task/gap-shared-instance-ws-gate-production-wiring`，worktree `/data/home/yale/work/claudecodeui-worktrees/gap-shared-instance-ws-gate-production-wiring`）。以下读数均为该树 2026-12-18 实测。

- 装配：`mountSharedInstanceRestGate(app)` 现在返回它构建的 `{accounts, sessions, tokens}`；`http-routes-wiring.ts` 把该 wiring 随 `mountHttpRoutes` 的返回值交给组合根；`main.ts` 以 `resolveSharedInstance: () => httpRoutes.sharedInstance` 传给 `createWebsocketComposition`。后者在 `mountWebsocketModule` 的 boot 贡献真正运行时（`compositionTable.run()`，位于 `mountHttpRoutes` 之后）解析 wiring，构建 ONE `createWsGate({ resolvePrincipal: createWebSocketAuthorizer({sessions,tokens}), registerConnection: accounts.registerConnection })`，同时注入 `verifyClient.authorizeSharedInstance` 与 `chat.sharedInstance`。`server/index.ts` 未改（仍是 19 行的 bootstrap）。
- AC1（判据）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/websocket/tests/shared-instance-wiring.test.ts` → `tests 4 / pass 4 / fail 0`，exit 0。判据驱动真实的 `createWebsocketComposition`（真实 `http.Server`、真实 `verifyWebSocketClient`、真实 `handleChatConnection`），账户/会话服务取自真实 `mountSharedInstanceRestGate` 的返回值。shared 臂：无 cookie → 401；Reader cookie 升级成功 → `activity.snapshot` rev=0，`activityStore.recordChange` 后 `activity.upsert` rev=1；`chat.send` → `AUTHORIZATION_DENIED`，control=0、runtime=0。mode-off 臂：`createSharedInstanceServices()` → null，shared cookie → 401，legacy HS256 JWT 升级成功，`chat.send` 到达 control=1，未知类型仍 `UNKNOWN_MESSAGE_TYPE`。
- AC2（生产引用）：`git grep -nE 'authorizeSharedInstance|createWsGate' -- server/websocket-wiring.ts server/index.ts` → 6 行命中（`server/websocket-wiring.ts:6,54,57,59,60,73`），`server/index.ts` 0 行。
- AC3（Reader 写帧）：同上判据 AC1，`chat.send` 在业务 seam 前被拒，control/runtime 计数 0。
- AC4（降权/禁用/吊销）：判据 AC2 读数——Writer `chat.send` → control=1；`setRole(reader)` 通过 REST 构建的同一 `accounts` registry 关闭在线 socket（4001）；旧 cookie 重新升级为 Reader，其 `chat.send` → `AUTHORIZATION_DENIED` 且 control 不增；`setStatus(disabled)` → 在线 socket 4001、新升级 401；`revokeSessions` → 下一帧 4001 且 control=0。
- AC5（其他升级路径）：判据 AC3——`/shell`、`/plugin-ws/demo`、`/voice-realtime` 无凭据各 401，disabled 身份各 401；Reader cookie 到达注入的 voice handler（voiceUpgrades=1）。
- AC6（单用户 + 回归）：mode-off 臂如上（无任何注入，legacy 路径逐字不变）。回归：`server/modules/websocket/tests/*.test.ts` 201/201 pass；`server/modules/auth/tests/shared-instance-*.test.ts` 107/107 pass；`server/shared/tests/composition-root-module-registration.test.ts`、`composition-root-wiring.test.ts`、`mcp-gateway-wiring.test.ts`、`mcp-production-session-wiring.test.ts`、`architecture-ratchet.test.ts`、`architecture-ratchet-pin-freshness.test.ts` 全绿；`npx tsc --noEmit -p server/tsconfig.json` exit 0。
- AC7（MU-11 审计）：审计脚本尚未在 develop（MU-11 仍为 `ready`，交付在其分支 `task/MU-11-security-audit`）。本次从该分支对**本 worktree**运行：
  `node /data/home/yale/work/claudecodeui-worktrees/MU-11-security-audit/scripts/shared-instance/security-audit.mjs --check --no-dynamic --root <this worktree>`
  → exit 0，`static=8/8`，`ws-gate-wiring` 读数 `6 production reference(s)`（修复前为 `no production reference`），`findings=1 filed`（即本任务），`errors=[]`。`--no-dynamic` 跳过了审计的 26 个动态负控（它们是 MU-11 自己的判据，在其分支上已 26/26）；`rest-gate-ordering` 保持 `gate mounted at line 161`（`mountSharedInstanceRestGate(app)` 的字面调用保留）。MU-11 落地后，字面命令 `node scripts/shared-instance/security-audit.mjs --check` 即在同一 wiring 上复跑。
- 套件红的真因与修法（2026-12-18 续跑）：上一轮 fan-in `static/lint` 红由本任务新增判据文件的 2 条 boundaries **error** 造成（suite-log 首条命名的是 warning，`grep ': error '` 才是诊断）：`shared-instance-wiring.test.ts:56 boundaries(dependencies)`（WebSocket 测试深引 auth 模块内部的 REST mount）与 `:59 boundaries(no-unknown)`（`server/websocket-wiring.ts` 不是 boundaries 注册元素）。两条深引都是判据「驱动 SHIPPED 生产组合」的本义，按仓库既有先例（`server/modules/auth/tests/shared-instance-reader.test.ts:74`、`server/modules/mcp-gateway/tests/knowledge-effective-config-launch-request.test.ts:24`）各加一行带理由的 `oxlint-disable-next-line`，判据行为不变。复测：`npm run lint` exit 0（0 error；722 warning 与 develop 同量），判据 4/4 pass exit 0，`npx tsc --noEmit -p server/tsconfig.json` exit 0，anti-drift Touches OK（7/7 文件在声明内），`registry-bare-filename-scan --check` exit 1 属已知非 quay 树 canary（本树无 `plugin/scripts/registry-bare-filename-scan.ts`，fan-in 记 not-applicable）。

## ADR-007 暗轴记录

- L_D architecture-ratchet: lineBudget=312747 pinned=312747 grandfathered=573（exit 0，9/9 pass；新增判据文件位于 tests/ 不计入 lineBudget）
- L_G server-import-cycle-budget: files=1003 staticEdges=4108 dynamicEdges=8 sccs=0（exit 0，16/16 pass）

## Touches

- server/websocket-wiring.ts
- server/index.ts
- server/main.ts
- server/http-routes-wiring.ts
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/websocket/index.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts (new)
- server/modules/websocket/tests/shared-instance-ws.test.ts
- server/modules/auth/tests/shared-instance-reader.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-shared-instance-ws-gate-production-wiring.md

## Blocker

**2026-12-18T15:48:02.056Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=16733 lint passed=false end_ms=1797608514061 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,static/lint changed=-]
- run_id：wk-prod-anchor
- session_id：0dc6364a-1632-4016-a8ed-767a8c053756

**2026-12-18 续跑（同一 worktree，同一分支）— 根因已修，待 fan-in 复跑**

- 该红是真实的本任务引入缺陷（新判据文件 2 条 boundaries error），不是环境 flake；已按上节 Evidence 最后一条修复并以 `b354f82fb fix(test): keep the shared-instance WS criterion lint-clean` 提交。
- 复测读数：`npm run lint` exit 0（0 error）；判据 `shared-instance-wiring.test.ts` 4/4 pass exit 0；`tsc --noEmit -p server/tsconfig.json` exit 0；AC7 生产引用 `git grep` 6 行；anti-drift Touches OK；bare-filename-scan exit 1 = 已知非 quay 树 canary（not-applicable）。
- 全量 suite 由 fan-in 重新机械执行。
