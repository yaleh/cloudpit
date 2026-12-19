---
id: gap-session-hosts-rest-inventory-unclassified
title: 共享实例 REST 清单把 /api/session-hosts 默认拒绝：Resident 标记、地址复制与 lifecycleMode 读数全部 403
status: ready
labels:
  - gap
  - defect
  - shared-instance
  - security
  - auth
  - multi-user
parent: null
children: []
extra:
  schema: execution
---
<!-- dedup-ref --> 相关但不重复：`gap-shared-instance-route-definition-registry`（AC-539，ready，未落地）交付 route-definition/route-registry 与真实 router stack 覆盖检查器，并明确把「剩余未分类 mount」留给阶段 2；`MU-04`（done）建立 mount 级 gate；`gap-discussions-rest-inventory-missing`（done）只补 discussions mount。本条是阶段 2 的第一个 P0 切片：把 `/api/session-hosts` 从默认拒绝里分类出来，修 Resident 标记/地址复制/lifecycleMode 读数的 403。

## Proposal

生产实测（2026-12-19 18:10 +0800，`SHARED_INSTANCE=1`，运行构建 `91b508406` / dist 16:47）：

- `GET /api/session-hosts?scope=active`、`GET /api/session-hosts/<id>` 对 **Owner** 也返回 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`（一次性 observer 账号与真实 user 同路由；gate 在认证/CSRF 之前判定）。
- 根因：`server/modules/auth/shared-instance/rest-inventory.ts:218` 仍是 `['/api/session-hosts', '*', '*', 'write', null]`，落在「Composition-table mounts with no classified operation yet」块；`rest-gate.ts:56-59` 在 `operation === null` 时先于认证/CSRF 拒绝。
- 客户端后果（同一因）：`useSessionHosts` 快照读不到（`src/shared/hooks/useSessionHosts.ts` 的 `readSnapshot` 失败时保留旧快照、永不恢复），`ResidentSessionBadge.tsx:186-189` 与 `ResidentMark.tsx:35-37` 因 `lifecycleMode` 缺失返回 null；`useSessionAddressCopy.load()` 走 `GET /api/session-hosts/:id`（`useSessionAddressCopy.ts:146`）失败后显示 "Address unavailable"，Resident 弹层本身因 pill 不存在而不可达；`SessionOptions.readSessionLifecycleMode` 失败回落 `per-run`，resident 会话菜单还会错误提供「转为 resident」。
- 「最近 30 分钟」的外观：快照停在最后一次成功读数，之后创建/更新的会话没有快照行（本会话 `3adc1a53-0e63-4947-ae0c-653d4cbda33e` 在 DB 里是 `lifecycle_mode='resident'`，页面却没有 pill）。
- 文档与运行时漂移：`docs/security/shared-instance-entry-inventory.json` 的 `rest:/api/session-hosts` 已声明 `operationClass: mixed` / `readerDecision: allow-read-only` / `writerOwner: writer`，运行时却对所有人默认拒绝。

## Plan

1. `server/modules/auth/shared-instance/rest-inventory.ts` 为真实路由补分类（对应 `server/modules/session-hosts/session-hosts.routes.ts:514/530/553/606`）：`GET /` 与 `GET /:sessionId` → `read` / `metadata.read`；`POST /:sessionId/start` 与 `POST /:sessionId/close` → `write` / `sessions.update`；保留尾部 `['/api/session-hosts','*','*','write',null]` 默认拒绝。
2. 在既有测试文件里补正/负控（不新建测试文件，避免 suite-duration 基线）：`server/modules/auth/tests/shared-instance-rest.test.ts`（未认证 401 而非 403 UNCLASSIFIED；Reader GET 200、Reader 写 403 FORBIDDEN；未命名形状仍 403 UNCLASSIFIED）、`server/modules/auth/tests/shared-instance-writer.test.ts`（Writer start/close 非 403）。
3. 运行时探针：隔离 shared-instance server 上贴 curl 读数（状态码 + body code）。一次性 observer 凭据可用 `node scripts/mint-token.mjs mint --db <auth.db> --out <file>` 得到；shared 会话 cookie 的注入配方见 `~/.claude/shared-lessons/cloudpit-shared-instance-browser-session-needs-cookie-and-sessionstorage.md`（JWT 之外还需要 `cp_shared_session` cookie 与 sessionStorage 的 identity/CSRF）。
4. 真实 UI 读数：共享实例会话页里 resident 会话头部出现 `[data-resident-badge]`、侧栏出现 `[data-resident-mark]`；会话菜单 Copy address 复制出非空 `address.value`；resident 会话菜单不再出现「转为 resident」。
5. 门禁：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts`、`node scripts/shared-instance/entry-audit.mjs --check`、`node --test scripts/shared-instance/tests/permission-ratchet.test.mjs`、`npm run typecheck`、`anti-drift-touches-check`。
6. 落地后重建 `dist-server` 并重启 3001（当前运行 dist 16:47），复跑 UI 读数。

## AC

- [ ] AC1（未认证不再是未分类）：未认证 `GET /api/session-hosts?scope=active`、`GET /api/session-hosts/probe`、`POST /api/session-hosts/probe/start`、`POST /api/session-hosts/probe/close` 返回 401 `SHARED_INSTANCE_UNAUTHENTICATED`（不再是 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`）；贴命令与响应体。
- [ ] AC2（角色矩阵）：隔离 shared-instance server 上，Reader（cookie+CSRF）`GET /` 与 `GET /:id` 返回 200；Reader 的 `POST /:id/start` 与 `POST /:id/close` 返回 403 `SHARED_INSTANCE_FORBIDDEN`；Writer/Owner 的 start/close 返回非 403（成功或应用级错误）；贴角色、请求、状态码。
- [ ] AC3（负控）：未命名的 session-hosts 形状（如 `DELETE /api/session-hosts/probe`）仍返回 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`，证明尾部默认拒绝行还在、不是整窗放行。
- [ ] AC4（criterion 全绿）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-rest.test.ts server/modules/auth/tests/shared-instance-writer.test.ts` 退出 0；`node scripts/shared-instance/entry-audit.mjs --check` 与 `node --test scripts/shared-instance/tests/permission-ratchet.test.mjs` 退出 0；`npm run typecheck` 退出 0。
- [ ] AC5（真实 UI）：共享实例会话页里，resident 会话（如 `3adc1a53-0e63-4947-ae0c-653d4cbda33e`）头部出现 `[data-resident-badge]`、侧栏出现 `[data-resident-mark]`；Copy address 复制出非空 `address.value`；resident 会话菜单不再出现「转为 resident」；贴截图与 `/api/session-hosts` 200 的网络读数。
- [ ] AC6（落地）：`anti-drift-touches-check --task gap-session-hosts-rest-inventory-unclassified --merge-target develop` 报告所有改动文件都在 Touches 内；重建 `dist-server` 并重启 3001 后复跑 AC5；Evidence 记录构建 SHA、命令、读数。

## DoD

真实共享实例里，最近活跃的 resident 会话在侧栏与头部都有 Resident 标记，Copy address 能用，lifecycleMode 不再回落 per-run；未认证与 Reader 的写仍被拒，未命名路由仍默认拒绝；单用户模式不受影响。以真实页面/HTTP 读数为准，不以测试存在代替。

## Touches

- tasks/gap-session-hosts-rest-inventory-unclassified.md
- server/modules/auth/shared-instance/rest-inventory.ts
- server/modules/auth/tests/shared-instance-rest.test.ts
- server/modules/auth/tests/shared-instance-writer.test.ts