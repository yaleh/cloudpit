---
id: gap-remote-access-server-surface
title: Remote Access connector 服务端面：挂载 /api/remote-access/* + start entry +
  release tag
status: ready
labels:
  - connector
  - m2
  - remote-access
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Cloudpit develop 已有 connector 的库（`server/modules/cloud/`，M2-1…M2-5）和 Settings → Remote Access UI，但**没有服务端 HTTP 面，也没有 connector start entry**：

- `git grep -n "/api/remote-access" -- server/` → 0 命中。`src/modules/settings/tabs/RemoteAccessSettingsTab.tsx:49-52` 调用的 `GET /status`、`POST /connect|poll|disconnect` 四个端点在服务端不存在。
- `git grep -n "DEVICE_AUTHORIZATION\|CLOUDPIT_CONNECTOR_CMD"` → 0 命中；没有会打印 device code 的 CLI。
- 现有只有库：`createCloudWiring` / `startDeviceFlow`（M2-1）、cloudflared manager（M2-2）、public origin（M2-3）、heartbeat/lifecycle（M2-4）、vendored contract + Settings UI（M2-5）。
- Pitlane 的 AC-007（`gap-p0-real-account-e2e`）因此被 park 为 needs-human：它无法按 "released connector" 驱动；AC3/4/5/DoD 保持未勾，不是 Pitlane 代码红。

本任务补齐 Cloudpit 侧的服务端面，并明确正式 start entry；release tag 与真实 dev-hub E2E 是人工门。

## Plan

1. 新增 `server/modules/cloud/remote-access.routes.ts`（或同包内等价路由文件），用 `authenticateToken` 挂载四个端点：
   - `GET /api/remote-access/status` → `RemoteAccessSnapshot`
   - `POST /api/remote-access/connect` → `RemoteAccessAuthorization`
   - `POST /api/remote-access/poll` → `RemoteAccessSnapshot`
   - `POST /api/remote-access/disconnect` → `RemoteAccessSnapshot`
   在 `server/http-routes-wiring.ts` 挂载；compose 走 `server/cloud-wiring.ts` 已有的 `createCloudWiring` / `createCloudLifecycle`。
2. `POST /connect` 调 `startDeviceFlow({ instanceName, machineId? }, { onAuthorization, onStatus })`，在 authorization 回调里把 `{ userCode, verificationUri, verificationUriComplete?, intervalSeconds?, expiresInSeconds? }` 存进进程内 pending 状态并返回给 UI；`POST /poll` 驱动后续状态；成功后 credentials 由 `CloudCredentialsStore` 以 0600 原子写入。
3. 明确 start entry（二选一并在文档/测试里钉住）：
   - (a) 新增 CLI 子命令 `cloudpit connector`（或 `cloudpit remote-access`），启动 device flow + cloudflared + heartbeat；或
   - (b) 明确 Settings UI + HTTP API 就是正式入口，不提供 CLI。
   不得依赖不存在的 `CLOUDPIT_CONNECTOR_CMD`。
4. cloudflared 启动：用 `resolveCloudflaredBinary` 的 SHA-256 校验路径 + `createCloudflaredManager({ binaryPath, tunnelToken, instanceId, instanceSecret, connectorBaseUrl })`；heartbeat 用 `createHeartbeatService`，`onStatus` 接 `createCloudLifecycle` 的 `applyStatus`（active 启动、suspended 停、revoked 停且拒绝再用凭证）。
5. 测试：路由级（connect/poll/status/disconnect，含 401、pending、success、revoked、secret 不出现在响应/日志）、start entry、cloudflared/heartbeat 生命周期；更新 `scripts/suite-duration-baseline.tsv`（如有新 server test 文件）。
6. 版本发布：在包含 start entry 的代码落 develop 后，由人 cut release tag（v3.2.x 或下一版本），并把 tag 与 start entry 写进 release notes；真实 dev-hub E2E 由人/Pitlane 协调执行。

## AC

- [x] AC1 四个路由已挂载且受 `authenticateToken` 保护：`git grep -n "/api/remote-access" -- server/` 命中路由注册；401 无 token、200 有 token 的路由测试通过。
- [x] AC2 `POST /connect` 返回 `{ userCode, verificationUri, verificationUriComplete?, intervalSeconds?, expiresInSeconds? }`；`POST /poll` 在 pending/success/revoked 三态正确；成功后凭证文件 0600 且不包含在 HTTP 响应中。
- [x] AC3 start entry 明确并有测试/文档：CLI 子命令 `cloudpit connector` 或 "UI + HTTP 是正式入口" 的明确决定；仓库内不再出现 `CLOUDPIT_CONNECTOR_CMD` 的假设。
- [x] AC4 cloudflared 生命周期：heartbeat `active` 启动、`suspended` 停止、`revoked` 停止并拒绝再使用凭证；测试覆盖三臂。
- [x] AC5 预检绿：`npm run typecheck`、相关 scoped 测试、`bash scripts/test.sh --for-task gap-remote-access-server-surface --allow-thin` 退出 0；anti-drift 只含 Touches。
- [ ] AC6 cut 带 start entry 的 release tag；Pitlane 用真实 dev hub 跑“connect → approve → 三凭证 0600 → cloudflared Registered → 公网 200 → revoke → Tunnel/DNS 清理”，并把读数写回 AC-007（待外部）

## DoD

- 贴出四个端点的路由注册与 401/200 测试读数；贴出 connect/poll/status/disconnect 的响应形状（脱敏）。
- 贴出 start entry 的决定与命令/UI 路径；贴出 cloudflared active/suspended/revoked 三臂读数。
- 贴出 `npm run typecheck`、scoped 测试、`bash scripts/test.sh --for-task gap-remote-access-server-surface --allow-thin` 的退出码与末行。
- 外部 release tag 与真实 dev-hub E2E 由人执行后贴回；执行者不得代 cut tag、不得使用主账号、不得把 token/secret 写进仓库或消息。

## 验证记录

- AC1: `git grep -n "/api/remote-access" -- server/` → `server/http-routes-wiring.ts:350:app.use('/api/remote-access', authenticateToken, createRemoteAccessModule().router);`，路由体在 `server/modules/cloud/remote-access.routes.ts`。路由测试：4 个端点匿名均 401；同一 4 个端点用真实 JWT（JWT_SECRET + 临时 auth.db 用户）均 200。
- AC2: connect 响应 `{userCode:"ABCD-EFGH",verificationUri:"https://hub.cloudpit.dev/device",verificationUriComplete:"…?code=ABCD-EFGH",intervalSeconds:5,expiresInSeconds:900}`；poll 依次 `pending → connected → revoked`；成功后 `stat(credentials.json).mode & 0o777 === 0o600`；TUNNEL_TOKEN / INSTANCE_SECRET 在 poll/status 响应正文与 logger 事件中均 0 命中（测试断言）。
- AC3: `docs/operations/remote-access-connector.md` 明示 “Settings → Remote Access UI plus the `/api/remote-access/*` HTTP API are the official start entry. There is no separate CLI subcommand.”；对 `server src scripts docs shared package.json` 的 git grep（排除定义该要求的 tasks/ 正文）命中 0。
- AC4: heartbeat 三臂读数：`active → tunnel.start()`；`suspended → tunnel.stop()` 且 `readCredentials()` 仍返回凭证；`active` 再恢复 `start`；`revoked → stop()` 且 `readCredentials() === null`，文件仍在盘上；revoked 后 heartbeat loop 不再启动 tunnel。
- AC5: `npm run typecheck` 退出 0（root + server + scripts）；`npx tsx --tsconfig server/tsconfig.json --test server/modules/cloud/tests/*.test.ts` → 60/60 pass；`bash scripts/test.sh --for-task gap-remote-access-server-surface --allow-thin` 退出 0，末行 `# pass 2 / # fail 0`（routes 768 ms、lifecycle 353 ms）；anti-drift exit 0（Touches 已补三个拆分文件）。全量 suite 是 fan-in 的合并闸，不在 worker 回合内运行。
- ADR-007 暗轴：`该轴仍暗,理由:本任务只补 Cloudpit 服务端路由与 start entry，不新增跨目录依赖边；L_D/L_G 图未变。`
- bare-filename scan：manual `--check` exit 1 的原因是 known-sample `plugin/scripts/quay-deliver.ts` 在本仓库不存在（非 quay plugin 树），不是本任务新增的 bare pin；本任务未新增 dead-set 脚本，按 not-applicable 记录，未伪造 carrier。
- AC6 保持未勾并标（待外部）：release tag 与真实 dev-hub E2E 是人工门，执行者不代 cut tag、不使用主账号。

## Cross-repo

- Pitlane: `gap-p0-real-account-e2e`（AC-007），状态 needs-human，blocker = Cloudpit server API + start entry missing。
- dev hub base：`PITLANE_BASE_URL=https://dev.cloudpit.dev/api/connector`（prod 默认 `https://hub.cloudpit.dev/api/connector`）。
- 凭证路径：默认 `<data dir>/cloud-connector/credentials.json`（0600），可用 `CLOUD_CONNECTOR_CREDENTIALS_PATH` 覆盖。
- slug guard：Cloudpit 不依赖 `p0-e2e-` 前缀；`remote-origin.service.ts` 只校验 bare `https://` origin。
- 账号年龄：`MIN_GITHUB_ACCOUNT_AGE_DAYS` 在 hub 侧；0 天账号只证明流程，30 天门槛由 hermetic gate 覆盖。

该轴仍暗,理由:本任务只补 Cloudpit 服务端路由与 start entry，不新增跨目录依赖边；L_D/L_G 图未变。

## Touches

- tasks/gap-remote-access-server-surface.md
- server/modules/cloud/remote-access.routes.ts
- server/modules/cloud/remote-access.service.ts
- server/modules/cloud/remote-access.session.ts
- server/modules/cloud/remote-access.types.ts
- server/modules/cloud/index.ts
- server/cloud-wiring.ts
- server/http-routes-wiring.ts
- server/modules/cloud/tests/remote-access.routes.test.ts
- server/modules/cloud/tests/remote-access-lifecycle.test.ts
- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx
- docs/operations/remote-access-connector.md
- scripts/suite-duration-baseline.tsv
- package.json
