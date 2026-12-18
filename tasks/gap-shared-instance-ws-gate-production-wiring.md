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

- [ ] 新判据 `server/modules/websocket/tests/shared-instance-wiring.test.ts` 退出 0：真实 `createWebsocketComposition` 在 `SHARED_INSTANCE=1` 下把 gate 注入升级与帧分发，在未设置时完全不注入。
- [ ] `git grep -nE 'authorizeSharedInstance|createWsGate' -- server/websocket-wiring.ts server/index.ts` 非空（生产引用存在）。
- [ ] Reader cookie 升级成功并收到 live 输出；`chat.send` 被 `AUTHORIZATION_DENIED` 拒绝且 control/runtime 计数为 0。
- [ ] 降权/禁用后的旧 JWT 与旧 cookie 在 WS 上不再保留写权限；Owner 吊销后在线 socket 以 4001 关闭，新升级 401。
- [ ] `/shell`、`/plugin-ws/`、`/voice-realtime` 的升级在 shared-instance 模式下同样经 Principal 判定，未认证/无权限拒绝。
- [ ] 单用户模式（`SHARED_INSTANCE` 未设置）WS 行为与现状逐字一致；既有 websocket 测试无回归。
- [ ] `node scripts/shared-instance/security-audit.mjs --check` 退出 0，`ws-gate-wiring` 为 production reference(s)，F1 可在审计中翻为 fixed。

## DoD

真实服务器组合根在 shared-instance 模式下启动后：(a) Reader 只能读 WS 流，任何写帧在业务 seam 前被拒；(b) 降权/禁用立即作用于已连接与新建 socket；(c) `/shell`/`/plugin-ws/`/`/voice-realtime` 不再是绕过路径；(d) 单用户安装行为不变；(e) MU-11 审计复跑读数从 F1 变为无旁路。

## Touches

- server/websocket-wiring.ts
- server/index.ts
- server/modules/auth/shared-instance-rest-wiring.ts
- server/modules/websocket/index.ts
- server/modules/websocket/tests/shared-instance-wiring.test.ts (new)
- server/modules/websocket/tests/shared-instance-ws.test.ts
- server/modules/auth/tests/shared-instance-reader.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-shared-instance-ws-gate-production-wiring.md
