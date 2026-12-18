---
id: shared-instance-source-entry-inventory
title: MU-01 Shared Instance 源码入口审计：可复跑的 REST/WS/MCP/代理/文件/terminal/端口转发/隐式启动入口清单
status: todo
labels:
  - shared-instance
  - security
  - audit
parent: null
children: []
extra:
  milestone: MU-01
  depends_on_display: []
goal_ac: AC-539
---
## Proposal

Shared Instance 的授权必须以“完整入口清单”为前提，但当前仓库没有任何一份可机械复跑的服务端入口清单。REST 挂载分散在 `server/http-routes-wiring.ts`、`server/mcp-gateway-oauth-wiring.ts` 与 `server/index.ts`；WebSocket 升级与消息分派在 `server/modules/websocket/services/**`；MCP 工具在 `server/modules/mcp-gateway/tools/**` 动态注册；PTY/terminal 在 `server/modules/websocket/services/ui/shell-websocket.service.ts`；代理在 `server/modules/websocket/services/transport/plugin-websocket-proxy.service.ts` 与 `server/modules/cli/connector.tunnel.ts`；文件在 `server/modules/file-tree/file-tree.routes.ts`；隐式启动在 `server/modules/session-hosts/**` 与 scheduled-messages。仅靠文件名 grep 会漏掉“注册表驱动”的入口和 UI 间接触发的服务端动作。

没有清单，MU-02 的默认拒绝棘轮就没有输入，也无法证明“新增入口未分类即红”。本任务只做审计、扫描器与读数，不修改任何产品运行时代码，不切换认证配置，不重启生产。

## Plan

1. 新增 `scripts/shared-instance/entry-inventory.mjs`：静态读取上述挂载表与注册表，输出稳定排序的 JSON（不含时间戳），每条记录 `{id, family, transport, source:{file,line,symbol}, semantics, classified}`。初始 `semantics` 必须如实写 `unknown`、`classified:false`。
2. 覆盖八个 family：`rest`、`ws`、`mcp`、`proxy`、`file`、`terminal`、`port-forward`、`implicit-start`。REST 以 `app.use(...)` 与 router 方法为锚；WS 以 upgrade 路径与 message `type` 为锚；MCP 以工具注册表为锚；terminal 以 shell-websocket 消息为锚；隐式启动以 session-host 启动、scheduled-message 触发点为锚。
3. 生成 `docs/evidence/shared-instance/entry-inventory.json`（权威读数）与 `docs/security/shared-instance-entry-inventory.md`（表格镜像）。
4. `--check` 校验 schema、id 唯一、file 存在、line 可定位、JSON/文档 id 集合一致；连续两次运行输出字节一致（sha256 相同）。
5. `--self-test` 负控：无 anchor、重复 id、未知 family 三种坏输入各自 exit 1 并点名；真实仓库正臂 exit 0。
6. 对仓库中实际不存在的 family（例如当前若无独立端口转发实现）必须显式记录 `absent` 与观察到的等价入口，不得编造条目。

## AC

- [ ] AC1：`node scripts/shared-instance/entry-inventory.mjs --check` 退出 0；stdout 同时给出 `entries=<n>` 与 `unclassified=<n>`；连跑两次生成的 JSON sha256 相同；JSON 可被 `node -e "JSON.parse(...)"` 解析。
- [ ] AC2：清单覆盖八个 family，且每类至少一条真实锚点：REST→`server/http-routes-wiring.ts` 的挂载行；WS→`server/modules/websocket/services` 的 message type；MCP→`server/modules/mcp-gateway/tools` 的注册；proxy→`server/modules/websocket/services/transport/plugin-websocket-proxy.service.ts`；file→`server/modules/file-tree/file-tree.routes.ts`；terminal→`server/modules/websocket/services/ui/shell-websocket.service.ts`；port-forward→真实入口或显式 `absent`；implicit-start→`server/modules/session-hosts` 与 scheduled-messages 的触发点。每条必须有 `file:line` 或显式 `absent` 理由。
- [ ] AC3：`--self-test` 三种坏输入各自退出 1，stderr 点名具体条目标识；正臂在真实仓库退出 0。
- [ ] AC4：`node scripts/shared-instance/entry-inventory.mjs --verify-doc` 退出 0；文档表格与 JSON 的 id 集合完全一致，删/增任一条都会让检查红。
- [ ] AC5：`git diff --name-only develop...HEAD` 只列 `## Touches` 中的文件；不修改 `server/`、`src/`、`shared/` 运行时代码；不重启任何服务。
- [ ] AC6：清单显式写出 `unclassified` 计数（本任务完成时允许全部未分类），不得预先把条目标成已分类来制造绿色；该 JSON 是 MU-02 棘轮的输入。

## DoD

- 真对象：扫描器被 `--check` 与 `--self-test` 实际执行，JSON/文档由扫描器生成而非手写；不是仅新增一个未被调用的文件。
- MU-02 能直接以 `docs/evidence/shared-instance/entry-inventory.json` 作为默认拒绝棘轮的输入；缺锚点或未分类时有确定的红。
- 审计报告记录当前真实入口数量、family 分布与 `absent` 项，并明确“本任务未改运行时代码”。

## Touches

- tasks/shared-instance-source-entry-inventory.md
- scripts/shared-instance/entry-inventory.mjs (new)
- docs/security/shared-instance-entry-inventory.md (new)
- docs/evidence/shared-instance/entry-inventory.json (new)
