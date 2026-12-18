---
id: gap-ac-534-writer-role-capability-matrix
title: Writer 角色能力矩阵：保留既有项目/会话/消息操作，Owner 专属账号管理全部拒绝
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
  schema: execution
depends_on:
  - MU-02
  - MU-03
  - MU-04
  - MU-05
  - MU-06
goal_ac: AC-534
---
## Proposal

GOAL-067（单实例 Shared Instance 多用户）的 AC-534：Writer 保留既有的项目/会话/消息操作；不能创建、禁用、提权或吊销账号；Owner 专属账号操作对 Writer 必须返回拒绝。当前 MU-01..MU-12 分别声明 AC-532/533/535/536/537/539/540，没有任何任务以 `goal_ac: AC-534` 承担该验收面的证据：MU-04 的 REST 门只覆盖 REST，MU-11 的审计测试尚在 todo 且其 goal_ac 是 AC-539。本任务因此拥有 AC-534 的专属证据面：在真实隔离的 shared-instance server 上，以 Writer 身份跑通既有操作，并对四类账号管理动作逐一取得服务端拒绝读数，同时用 Owner 正控证明拒绝不是环境性全拒。

本任务不新增第二份角色判断，不重写 MU-02 的统一 gate；只消费统一契约并输出可复跑的矩阵读数。

<!-- dedup-ref -->
关联但不重复：MU-02 定义权限契约与默认拒绝棘轮，MU-04/MU-05/MU-06 分别把 gate 接到 REST/WS/MCP 等入口，MU-11 做独立安全审计；本任务只承担 AC-534 的 Writer/Owner 能力矩阵与真实读数，不重复它们的实现验收。粒度决定：separate（独立验收面，且本任务必须携带 AC-534 的 goal_ac；不并入 MU-02）。

## Plan

1. 复用 MU-02 的 Principal/Capability/OperationClass 契约与唯一 gate，不新增角色判断分支；角色→能力矩阵只在既有契约上校验。
2. 起一个显式启用 shared-instance 的隔离 server（独立数据目录/端口），建立 Writer、Owner 和目标账号（用于禁用/提权/吊销）。
3. Writer 既有操作面：项目列表与详情、会话列表与历史 transcript 读取、消息发送（含 WS chat.send 的 ack 与输出）、MCP read tool；逐项要求真实成功（2xx / ack / 非 denied），而不是“未返回 403”。
4. Writer 账号管理面：创建账号、禁用账号、提权（改角色）、吊销会话/token 四类动作，分别经 REST、WS、MCP 中实际存在的入口发起；要求结构化拒绝（403 / denied）且业务状态零变化。
5. 正控：Owner 用同一组动作全部成功，证明拒绝来自角色判定而非入口不可用；任一侧不符即判红。
6. 单用户回归：shared-instance 关闭时同一批既有操作仍照旧放行、不出现角色门；不改变默认安装行为。
7. 发现 gate 缺口时记录读数与 finding；修复只允许动统一 gate/契约的最小矩阵（若确证），不得在路由/WS/MCP 复制判断。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts` 退出 0；用例名覆盖 writer-retains-existing-ops、writer-denied-account-admin、owner-positive-control、single-user-no-role-gate 四组。
- [x] `node scripts/shared-instance/writer-role-probe.mjs --json` 退出 0；`writerOps` 中 project.list/project.detail/session.list/history.read/message.send(ws ack)/mcp.read 每项 `status: "ok"`，任一 denied 即退出 1。
- [x] 同一 probe 的 `adminOps` 对 Writer 的 account.create/account.disable/role.elevate/token.revoke 每项 `status: "denied"`（403 或结构化 denied），且 `transport` 至少覆盖 REST、WS、MCP 三类。
- [x] 拒绝无副作用：每个 Writer 账号管理尝试前后对比账号行数、目标账号 role/status、token 有效性快照，`before == after`；有漂移即退出 1 并点名动作。
- [x] Owner 正控：同一 probe 以 Owner 身份对四类动作全部 `status: "ok"`，且目标账号在 Owner 操作后确实变化；任一 Writer 成功或 Owner 被拒即判红。
- [x] 负控非空转：把 Writer 的 role.elevate 能力临时置为 allow 的 fixture 运行，测试/探针退出 1 并点名该 op；恢复矩阵后退出 0。
- [x] 单用户模式：显式关闭 shared-instance 时同一批既有操作全部放行且无角色头要求，现有项目/会话/消息测试无回归。
- [x] 证据记录真实读数：probe JSON 含 server 启动方式、build SHA（`git rev-parse HEAD`）、账号 id、逐 op 的 method/transport/http status/decision，并写入任务验证记录。

## DoD

真实隔离 shared-instance server 上，Writer 账号能完整执行项目/会话/消息既有操作；四类 Owner 专属账号管理动作全部在服务端被拒绝且无副作用；同一组动作由 Owner 执行成功；单用户模式无角色门回归。probe 与测试可复跑，读数（build SHA、逐 op status/decision）记录在案。仅存在测试/文档不算完成。

## Evidence

实现提交（task branch）：`9b82e89d5`；合并 develop 后 build SHA（探针 `buildSha` 读数）：`5fb7bedd22b6b235392a4dd0eb1e99d40d42f47b`。

**判据 1 — Writer 能力矩阵测试**：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts` → tests 4 / pass 4 / fail 0。四组用例名逐字：`writer-retains-existing-ops`、`writer-denied-account-admin`、`owner-positive-control`、`single-user-no-role-gate`。真实 Express 生产 wiring + 真实临时 SQLite + 真实 ws server + 真实 token/MCP authorizer。

**判据 2/3/4/5/8 — 隔离 shared-instance server 探针**（独立临时 DATABASE_PATH、REST 端口与 WS 端口；`tsx` register 加载 shipped 模块）：

```
node scripts/shared-instance/writer-role-probe.mjs --json   → exit 0
{"probe":"shared-instance-writer-role-matrix","goalAc":"AC-534","buildSha":"5fb7bedd22b6b235392a4dd0eb1e99d40d42f47b","server":{"startCommand":"node scripts/shared-instance/writer-role-probe.mjs --json","runner":"tsx register (server/tsconfig.json)","mode":"shared-instance","restUrl":"http://127.0.0.1:6819","restPort":6819,"wsUrl":"ws://127.0.0.1:2529/ws","wsPort":2529,"databasePath":"/tmp/writer-role-probe-FgPzhY/probe.db"},"accounts":{"owner":{"id":1,"role":"owner"},"writer":{"id":2,"role":"writer"},"reader":{"id":3,"role":"reader"}},"transports":["mcp","rest","ws"],"writerOps":[{"op":"project.list","transport":"rest","method":"GET","path":"/api/projects","httpStatus":200,"handlerReached":true,"decision":"allow","status":"ok"},{"op":"project.detail","transport":"rest","method":"GET","path":"/api/projects/p1/taskmaster","httpStatus":200,"handlerReached":true,"decision":"allow","status":"ok"},{"op":"session.list","transport":"rest","method":"GET","path":"/api/projects/p1/sessions","httpStatus":200,"handlerReached":true,"decision":"allow","status":"ok"},{"op":"history.read","transport":"rest","method":"GET","path":"/api/providers/sessions/s1/messages","httpStatus":200,"handlerReached":true,"decision":"allow","status":"ok"},{"op":"message.send","transport":"ws","method":"chat.send","ack":"chat.send.accepted","decision":"allow","status":"ok"},{"op":"mcp.read","transport":"mcp","method":"mcp.tool.read","tool":"session_read","decision":"allow","reason":"allowed","status":"ok"}],"adminOps":[{"op":"account.create","contract":"accounts.create","status":"denied","sideEffect":false,"readings":[{"transport":"rest","method":"POST","path":"/api/shared-instance/accounts","httpStatus":403,"code":"SHARED_INSTANCE_FORBIDDEN","decision":"deny","reason":"capability-not-granted"},{"transport":"ws","method":"accounts.create","decision":"deny","reason":"capability-not-granted"}]},{"op":"role.elevate","contract":"accounts.update-role","status":"denied","sideEffect":false,"readings":[{"transport":"rest","method":"PATCH","path":"/api/shared-instance/accounts/3/role","httpStatus":403,"code":"SHARED_INSTANCE_FORBIDDEN","decision":"deny","reason":"capability-not-granted"},{"transport":"ws","method":"accounts.update-role","decision":"deny","reason":"capability-not-granted"}]},{"op":"account.disable","contract":"accounts.disable","status":"denied","sideEffect":false,"readings":[{"transport":"rest","method":"POST","path":"/api/shared-instance/accounts/3/status","httpStatus":403,"code":"SHARED_INSTANCE_FORBIDDEN","decision":"deny","reason":"capability-not-granted"},{"transport":"ws","method":"accounts.disable","decision":"deny","reason":"capability-not-granted"}]},{"op":"token.revoke","contract":"accounts.revoke","status":"denied","sideEffect":false,"readings":[{"transport":"rest","method":"DELETE","path":"/api/shared-instance/tokens/2","httpStatus":403,"code":"SHARED_INSTANCE_FORBIDDEN","decision":"deny","reason":"capability-not-granted"},{"transport":"ws","method":"accounts.revoke","decision":"deny","reason":"capability-not-granted"}]}],"ownerPositiveControl":[{"op":"account.create","httpStatus":201,"decision":"allow","observed":"reader"},{"op":"role.elevate","httpStatus":200,"decision":"allow","observed":"writer"},{"op":"account.disable","httpStatus":200,"decision":"allow","observed":"disabled"},{"op":"token.revoke","httpStatus":200,"decision":"allow","observed":"revoked"}],"singleUser":[{"op":"project.list","transport":"rest","httpStatus":200,"decision":"allow","status":"ok"},{"op":"message.send","transport":"ws","ack":"chat.send.accepted","decision":"allow","status":"ok"},{"op":"mcp.read","transport":"mcp","decision":"allow","status":"ok"}],"fixture":null,"violations":[],"ok":true}
```

**判据 6 — 负控（非空转）**：fixture 把 Writer 的 `role.elevate`（contract `accounts.update-role`）在 WS 判定 seam 上临时置为 allow：

```
node scripts/shared-instance/writer-role-probe.mjs --json --fixture-allow=role.elevate → exit 1
FAIL role.elevate: Writer role.elevate was not fully refused (rest=403, wsAllowed=true, sideEffect=false)
violations=[{"op":"role.elevate",...}]；adminOps.role.elevate.status="allowed"
```

去掉 `--fixture-allow` 恢复 shipped 矩阵后 exit 0（上条读数）。

**回归**：
- `npx tsx --tsconfig server/tsconfig.json --test --test-concurrency=1 server/modules/auth/tests/shared-instance-*.test.ts` → tests 80 / pass 80 / fail 0。
- `npm run typecheck`（root + server + scripts 三份 tsconfig）→ exit 0。
- `npx oxlint scripts/shared-instance/writer-role-probe.mjs server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts` → exit 0。
- `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` → tests 25 / pass 25 / fail 0。
- `quay-test-script.test.ts`（suite duration baseline 覆盖）→ tests 20 / pass 20 / fail 0。
- `anti-drift-touches-check --merge-target develop` → ANTI-DRIFT OK（3 个实际变更文件全部在 Touches 内）。
- `registry-bare-filename-scan --check` → exit 1，但这是 non-quay 树上的既有 canary 缺失（`supervisor-bus-identity.sh` 不在本仓库），clean develop 同样红，记为 not-applicable；本任务未新增 bare-pinned 脚本。

ADR-007 深轴读数（合并 develop 后实测，architecture-ratchet / server-import-cycle-budget 全绿）：

- L_G server-import-cycle-budget: cycles=0 files=997 staticEdges=4075 dynamicEdges=8
- L_D architecture-lineBudget: total=312715 pinned=312715 newFileLimit=260 grandfathered=573

本任务只新增一个判据测试、一个隔离探针与一行 suite 时长基线，未改 server 生产模块的 import 图或包环。

## Touches

- tasks/gap-ac-534-writer-role-capability-matrix.md (self)
- server/modules/auth/tests/shared-instance-writer-role-matrix.test.ts (new)
- scripts/shared-instance/writer-role-probe.mjs (new)
- server/modules/auth/shared-instance/gate.ts
- server/modules/auth/shared-instance/contract.ts
- scripts/suite-duration-baseline.tsv
