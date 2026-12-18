---
id: gap-ac-533-reader-criterion-test-path
title: AC-533 判据落位：Reader 浏览白名单 + 全部写入口服务端拒绝（shared-instance-reader.test.ts）
status: ready
labels:
  - gap
  - shared-instance
  - multi-user
  - security
  - auth
parent: null
children: []
extra:
  goal: GOAL-067
  schema: execution
goal_ac: AC-533
---
## Proposal

AC-533 的 criterion 逐字点名 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-reader.test.ts`，但该文件在当前树不存在，goal gate 反复读到 `Could not find 'server/modules/auth/tests/shared-instance-reader.test.ts'`（最近一次 evidence：2026-12-18T12:42:33.241Z，verdict=fail）。criterion 从未真正执行过。

此前声称 AC-533 的三个任务（MU-04 REST、MU-06 MCP/代理/文件/terminal/端口转发/隐式启动、MU-08 Reader 只读 UI）全部 status=done，证据本身不假：它们各自在自选路径写了 `shared-instance-rest.test.ts`、`shared-instance-mcp.test.ts`、`shared-instance-proxy-file-terminal.test.ts` 和 `src/modules/settings/tests/shared-instance-reader-ui.test.tsx`，但没有任何一个创建判据点名的 `server/modules/auth/tests/shared-instance-reader.test.ts`。也就是说，行为断言分散存在、各自当天可跑，但承接 AC-533 的判据落位路径从未存在——这属于「AC 判据路径与回归测试落位必须逐字对齐」的缺失，而不是 Reader 授权行为整体缺失。上一轮修复没有 hold 的原因正是它把证据写在了别的文件名下。

本任务只做「判据落位 + 汇总验收」：在判据点名的路径创建一份 Reader 验收矩阵测试，复用已 ship 的统一 gate/contract（不重写权限判断），把散落在 MU-04/05/06/08 各测试里的正负臂汇总为一份可直接执行的 AC-533 读数；若矩阵暴露真实的 gate 缺口，只允许改统一 gate/契约的最小面并记录。不放大 expect，不改写单用户默认行为。

<!-- dedup-ref --> 关联但不重复：MU-11（status todo，goal_ac AC-539）的 Touches 与 AC 也声明 `server/modules/auth/tests/shared-instance-reader.test.ts`；本任务交付该共享测试文件后，MU-11 的该条断言变为可直接执行，但 MU-11 是独立安全审计面（AC-539），本任务只承担 AC-533 的 Reader 验收矩阵。粒度决定：separate（独立验收面，且本任务必须携带 AC-533 的 goal_ac）。

## Plan

1. 在 `server/modules/auth/tests/shared-instance-reader.test.ts` 建一份真实隔离的 shared-instance 服务端测试：真实临时 SQLite（`DATABASE_PATH`）+ 真实 Express + 真实 `ws` 连接 + 真实 MCP tool authorizer + `entry-gate` 中间件；角色 principal 走 shipped 的 cookie/token 解析路径，不手写第二份角色判断。
2. 浏览正臂（Reader 必须成功，不是「未返回 403」）：REST 白名单 GET（projects.list/detail、sessions.list/detail、transcripts.read、realtime 输出、metadata.read「settings/features」「system」等）经 `mountSharedInstanceRestGate` 命中真实 handler；WS 的 `activity.subscribe` 收到 `activity.snapshot` 与后续 `activity.upsert`；MCP `mcp.tool.read` 放行；file surface 的 `files.read` 放行。每一项断言真实 2xx/ack/decision=allow。
3. 写入口负臂（服务端拒绝且无副作用），至少覆盖 AC expect 列出的全部 transport：REST 写（项目创建/删除、会话创建/更新/删除、消息写、文件写/上传、设置写、插件写）返回 403 且 handler 计数 0；WS 写帧（`chat.send`、`chat.edit-send` 等）在业务 handler 前 deny；MCP 写工具（`mcp.tool.write`）抛 `SHARED_INSTANCE_FORBIDDEN` 且 tool body/spawn 未调用；proxy request（remote-access/browser-use）在 tunnel/runtime service 前拒绝；`files.write` 在文件服务前拒绝；`terminal.create`、`port-forward.open`、`agents.launch`（隐式启动）在 spy handler 前拒绝。每个拒绝断言结构化 code/reason，并断言 before/after 的账号行、文件、进程、隧道快照一致。
4. 默认拒绝：未分类 operation（运行时挂载 `/api/fixture-unclassified` 或未分类 MCP tool/WS frame）对 Owner 也 deny，证明 Reader 白名单不是「猜读」。
5. 单用户回归：`SHARED_INSTANCE` 关闭时同一批既有操作照旧放行，不出现角色门。
6. 为新增 server 测试文件追加 duration baseline 行：`node scripts/reseal-change-impact-pins.mjs --test server/modules/auth/tests/shared-instance-reader.test.ts --task gap-ac-533-reader-criterion-test-path`，并跑 `server/shared/tests/quay-test-script.test.ts` 的覆盖判据。
7. 若矩阵红在 shipped gate 的真实缺口上：只在 `server/modules/auth/shared-instance/` 的统一 gate/contract 内做最小修复并写进 Evidence，禁止在路由/WS/MCP/代理复制权限判断；若红在测试自身（fixture/import），修测试。

## AC

- [x] `test -f server/modules/auth/tests/shared-instance-reader.test.ts` 退出 0；`grep -c "^test(" server/modules/auth/tests/shared-instance-reader.test.ts` ≥ 8，用例名覆盖 reader-browses-whitelist、reader-rest-write-denied、reader-ws-write-denied、reader-mcp-write-denied、reader-proxy-file-terminal-portforward-denied、reader-implicit-launch-denied、unclassified-default-deny、single-user-passthrough。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-reader.test.ts` 退出 0，读数 tests=pass、fail 0。
- [x] 浏览正臂：Reader 对 AC-533 白名单内 REST GET 全部 200 并命中真实 handler；WS `activity.subscribe` 收到 snapshot 与 upsert；MCP read tool 的 decision=allow；file `files.read` 放行。
- [x] 写入口负臂：REST/WS/MCP/proxy/file/terminal/port-forward/implicit-launch 的每一类写操作对 Reader 返回结构化 403/deny（含 `SHARED_INSTANCE_FORBIDDEN` 或 contract reason），且对应 handler/service/spawn 计数为 0。
- [x] 无副作用：每个写尝试前后账号行数、目标账号 role/status、临时文件集合、进程/隧道快照 `before == after`；任一漂移即退出 1 并点名该 transport。
- [x] 默认拒绝：未分类的新 REST mount / 未分类 MCP tool / 未分类 WS frame 对 Owner 也 deny（`unknown-operation`），证明 Reader 白名单不是兜底 allow。
- [x] 单用户回归：`SHARED_INSTANCE` 关闭时同一批既有项目/会话/消息操作全部放行且无角色门；现有 `shared-instance-*` 测试无回归。
- [x] `node scripts/reseal-change-impact-pins.mjs --test server/modules/auth/tests/shared-instance-reader.test.ts --task gap-ac-533-reader-criterion-test-path` 退出 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` 退出 0（duration baseline 覆盖与格式判据仍绿）。
- [x] `npx tsc --noEmit -p server/tsconfig.json` 退出 0；`npx oxlint server/modules/auth/tests/shared-instance-reader.test.ts scripts/suite-duration-baseline.tsv` 退出 0。
- [ ] 合并 develop 后由 goal driver 复录 `quay goal gate AC-533 --store --root <主检出>` 为 verdict=pass 且 `payload.treeSha` 等于当时 HEAD 的树（待外部）。

## DoD

主检出上 AC-533 的 criterion 命令逐字退出 0：Reader 能浏览允许的项目/会话/历史 transcript/实时输出/必要元数据，REST、WS、MCP、代理、文件、terminal、端口转发和隐式启动的所有写入口在服务端被拒绝且无副作用；未分类入口默认拒绝；单用户模式无回归。goal gate 记录 pass 且 treeSha 与当前树一致。既有的分面测试文件保留自己的职责，但 AC-533 的判据路径必须真实存在并通过；只改 task 文件、只改判据文字、或只写文档都不算完成。

## Evidence

**判据命令（合并 develop 后，worktree /data/home/yale/work/wt-gap-ac-533，HEAD 61c7f81c2）：**

```
$ npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-reader.test.ts
ℹ tests 8 / pass 8 / fail 0 / cancelled 0 / skipped 0 / duration_ms 2301.492812
$ test -f server/modules/auth/tests/shared-instance-reader.test.ts   # 0
$ grep -c "^test(" server/modules/auth/tests/shared-instance-reader.test.ts   # 8
```

**逐 transport 读数（全部来自真实进程内服务/真实 socket，权限判断只走 shipped gate/contract）：**

- 浏览正臂：7 条白名单 REST GET（projects.list / projects.detail / sessions.list / sessions.detail / transcript.read / metadata.read ×2）全部 200 且命中真实 handler；WS `activity.subscribe` 收到 `activity.snapshot` rev=0，`activityStore.recordChange` 后收到 `activity.upsert` rev=1；MCP `session_read` → decision=allow、operation=`mcp.tool.read`、capability=`metadata.read`；file `GET /api/file-tree/browse-filesystem` 200 且 browse 服务被调用 1 次。
- REST 写：`projects.create`/`projects.delete`/`sessions.create`/`sessions.update`/`sessions.delete`/`files.write`×2 → 403 `SHARED_INSTANCE_FORBIDDEN`；`messages.send` REST 载体、`/api/settings/*`、`/api/plugins/*` 无 inventory operation → 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED`；10 条 handler 计数全部 0。
- WS 写：`chat.send`、`chat.edit-send`、`chat.abort`、`chat.cancel-queued`、`chat.stop-task`、`chat.permission-response`、`cockpit.event` 全部回 `protocol_error` / `AUTHORIZATION_DENIED`；control.send / control.abort / control.cancelQueued / approval / runtime 计数全 0。
- MCP 写：`session_send`（write）→ allowed=false、code=`SHARED_INSTANCE_MCP_FORBIDDEN`、reason=`reader-not-whitelisted`，tool body 计数 0；Writer 同一调用 body 计数 1。
- proxy：remote-access `POST /connect` Reader 403 且 tunnel 服务计数 0；Writer 200、计数 1。file：`POST /create-folder` Reader 403 `SHARED_INSTANCE_FORBIDDEN` 且写服务 0；Writer 200、1。terminal.create / port-forward.open：Reader 403 且 spy handler 0；Writer 200、各 1。
- 隐式启动：`agents.launch` Reader 403 且 spawn 计数 0；Writer 200、spawn 1。
- 无副作用：每个拒绝面在拒绝前后 `effectSnapshot()` 相等（账号行 id/role/status、effect 目录文件集合、进程/隧道计数）。
- 默认拒绝：未分类 REST mount → 403 `SHARED_INSTANCE_ROUTE_UNCLASSIFIED` 且 handler 0；未分类 MCP tool → `unknown-operation` + `SHARED_INSTANCE_MCP_FORBIDDEN`；未分类 WS frame → `AUTHORIZATION_DENIED`，gate record `unclassified=true` / `unknown-operation`；三者 Owner 同样被拒。
- 单用户：`mountSharedInstanceRestGate` 返回 null；surface gate `enabled:false` 直通（200/1 次）；MCP authorizer `enabled:false` 全 allow 且 0 条 record；legacy WS `chat.send` 抵达 control.send 1 次。

**既有 shared-instance 回归（合并 develop 后）：**`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-*.test.ts` 退出 0（tests 101 / pass 101 / fail 0）；`npx vitest run src/modules/settings/tests/shared-instance-reader-ui.test.tsx` 退出 0（tests 6 / pass 6）。

**duration baseline：**`node scripts/reseal-change-impact-pins.mjs --test server/modules/auth/tests/shared-instance-reader.test.ts --task gap-ac-533-reader-criterion-test-path --check` 退出 0，读数 rows=683 collected=682 covered=682 coverage=100.00% floor=90%（该行已随本分支追加：`1\tserver/modules/auth/tests/shared-instance-reader.test.ts`）。

**typecheck / lint：**`npx tsc --noEmit -p server/tsconfig.json` 退出 0；`npx oxlint server/modules/auth/tests/shared-instance-reader.test.ts scripts/suite-duration-baseline.tsv` 退出 0（仅一条 `boundaries/dependencies` 豁免，用于 shipped `verifyWebSocketClient` 深导入——websocket barrel 未发布该升级检查）。

**quay-test-script.test.ts：**合并 develop 后 `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` 退出 0（tests 20 / pass 20 / fail 0）。

**合并 develop：**本轮 `git merge --no-edit develop` 无冲突（任务文件与 duration baseline 均无冲突），HEAD 61c7f81c2。

**anti-drift：**`anti-drift-touches-check.js --task gap-ac-533-reader-criterion-test-path --worktree /data/home/yale/work/wt-gap-ac-533 --merge-target develop` → `ANTI-DRIFT OK — 2 actual file(s), all within declared Touches`（exit 0）。

**dead-set-check：**`registry-bare-filename-scan.js --check --root /data/home/yale/work/wt-gap-ac-533` 退出 1，原因为 scanner 自身 canary 样本 `supervisor-bus-identity.sh` 在本仓库 `plugin/scripts/`（仅 runner-static-gate.ts）不存在，develop 上同值复现；机械 fan-in 仅在该插件脚本存在时才运行，记 `dead-set-check: not-applicable`，未造 carrier（见项目 memory registry-bare-filename-scan-red-on-non-quay-tree）。

**goal gate：**AC-533 的 goal gate 复录属外部（需在合并后的主检出重跑 `quay goal gate AC-533 --store --root <主检出>` 且 `payload.treeSha` 等于当时 HEAD 树），本任务不代录，该条 AC 保持未勾。

该轴仍暗,理由:本任务只新增一个 `server/modules/auth/tests/` 下的判据文件与一行 duration 基线，未增删或移动生产模块导入边，L_D/L_G 无归属读数。

## Touches

- server/modules/auth/tests/shared-instance-reader.test.ts (new)
- scripts/suite-duration-baseline.tsv
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/gate.ts
- server/modules/auth/shared-instance/entry-gate.ts
- server/modules/auth/shared-instance/ws-gate.ts
- server/modules/auth/shared-instance/mcp-gate.ts
- tasks/gap-ac-533-reader-criterion-test-path.md (self)
