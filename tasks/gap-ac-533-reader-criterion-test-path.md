---
id: gap-ac-533-reader-criterion-test-path
title: AC-533 判据落位：Reader 浏览白名单 + 全部写入口服务端拒绝（shared-instance-reader.test.ts）
status: todo
labels:
  - gap
  - shared-instance
  - multi-user
  - security
  - auth
parent: null
children: []
extra:
  schema: execution
  goal: GOAL-067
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

- [ ] `test -f server/modules/auth/tests/shared-instance-reader.test.ts` 退出 0；`grep -c "^test(" server/modules/auth/tests/shared-instance-reader.test.ts` ≥ 8，用例名覆盖 reader-browses-whitelist、reader-rest-write-denied、reader-ws-write-denied、reader-mcp-write-denied、reader-proxy-file-terminal-portforward-denied、reader-implicit-launch-denied、unclassified-default-deny、single-user-passthrough。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-reader.test.ts` 退出 0，读数 tests=pass、fail 0。
- [ ] 浏览正臂：Reader 对 AC-533 白名单内 REST GET 全部 200 并命中真实 handler；WS `activity.subscribe` 收到 snapshot 与 upsert；MCP read tool 的 decision=allow；file `files.read` 放行。
- [ ] 写入口负臂：REST/WS/MCP/proxy/file/terminal/port-forward/implicit-launch 的每一类写操作对 Reader 返回结构化 403/deny（含 `SHARED_INSTANCE_FORBIDDEN` 或 contract reason），且对应 handler/service/spawn 计数为 0。
- [ ] 无副作用：每个写尝试前后账号行数、目标账号 role/status、临时文件集合、进程/隧道快照 `before == after`；任一漂移即退出 1 并点名该 transport。
- [ ] 默认拒绝：未分类的新 REST mount / 未分类 MCP tool / 未分类 WS frame 对 Owner 也 deny（`unknown-operation`），证明 Reader 白名单不是兜底 allow。
- [ ] 单用户回归：`SHARED_INSTANCE` 关闭时同一批既有项目/会话/消息操作全部放行且无角色门；现有 `shared-instance-*` 测试无回归。
- [ ] `node scripts/reseal-change-impact-pins.mjs --test server/modules/auth/tests/shared-instance-reader.test.ts --task gap-ac-533-reader-criterion-test-path` 退出 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/quay-test-script.test.ts` 退出 0（duration baseline 覆盖与格式判据仍绿）。
- [ ] `npx tsc --noEmit -p server/tsconfig.json` 退出 0；`npx oxlint server/modules/auth/tests/shared-instance-reader.test.ts scripts/suite-duration-baseline.tsv` 退出 0。
- [ ] 合并 develop 后 `quay goal gate AC-533 --store --root <主检出>` 记录 verdict=pass，`payload.treeSha` 等于当时 HEAD 的树。（待外部：只能在本任务落地并合入 develop 后由 goal driver 复录。）

## DoD

主检出上 AC-533 的 criterion 命令逐字退出 0：Reader 能浏览允许的项目/会话/历史 transcript/实时输出/必要元数据，REST、WS、MCP、代理、文件、terminal、端口转发和隐式启动的所有写入口在服务端被拒绝且无副作用；未分类入口默认拒绝；单用户模式无回归。goal gate 记录 pass 且 treeSha 与当前树一致。quarantine 的旧测试文件保留自己的职责，但 AC-533 的判据路径必须真实存在并通过；只改 task 文件、只改判据文字、或只写文档都不算完成。

## Evidence

（执行时填写：criterion 命令的 tests/pass/fail 读数、逐 transport 的 status/decision、side-effect 快照、duration baseline 行、typecheck/oxlint 结果、goal gate payload.treeSha。）

## Touches

- server/modules/auth/tests/shared-instance-reader.test.ts (new)
- scripts/suite-duration-baseline.tsv
- server/modules/auth/shared-instance/contract.ts
- server/modules/auth/shared-instance/gate.ts
- server/modules/auth/shared-instance/entry-gate.ts
- server/modules/auth/shared-instance/ws-gate.ts
- server/modules/auth/shared-instance/mcp-gate.ts
- tasks/gap-ac-533-reader-criterion-test-path.md (self)
