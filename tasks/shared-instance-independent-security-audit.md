---
id: shared-instance-independent-security-audit
title: MU-11 独立安全审计：黑盒覆盖全部入口、撤权与默认拒绝，critical/high 未关闭不得完成
status: todo
labels:
  - shared-instance
  - security
  - audit
parent: null
children: []
extra:
  milestone: MU-11
depends_on:
  - shared-instance-rest-authorization
  - shared-instance-ws-authorization-live-revoke
  - shared-instance-mcp-remote-proxy-authorization
  - shared-instance-login-owner-admin-ui
  - shared-instance-reader-readonly-ui
  - shared-instance-approval-attribution-ledger
  - shared-instance-concurrency-verification
goal_ac: AC-539
---
## Proposal

实现者自己的正臂测试会遗漏“没写到测试里的入口”。安全审计必须独立于实现：从 MU-01 的入口清单出发，用黑盒 HTTP/WS/MCP/代理客户端逐项尝试越权，而不是 import 授权模块自证。审计范围覆盖 REST、WS、MCP、远程、代理、文件、terminal、端口转发、隐式启动，以及认证/会话/CSRF/token/撤权路径。

本任务不写产品功能；它产生可复跑的审计脚本与证据，任何可绕过 Reader 只读、重复审批、撤权窗口或未分类入口的发现都必须以独立任务回报；存在未关闭的 critical/high 发现时本任务不得 done。

## Plan

1. `scripts/shared-instance/security-audit.mjs`：只依赖入口清单与网络协议，不 import 产品授权实现；启动隔离实例（临时数据目录/端口），创建三角色，逐项发送攻击请求。
2. 攻击矩阵：Reader 对每个写入口（REST 方法族、WS 写 type、MCP 写工具、远程/代理/隧道、文件写、terminal 输入、隐式启动）的越权尝试；缺失/伪造/过期 cookie、CSRF 缺失、他人 token、撤权后旧连接；未分类路径/工具/消息 type；重复审批；跨用户会话读取；日志/响应 secret 泄漏。
3. 每个用例记录：入口 id、request、预期拒绝、实际 status/code、副作用计数、是否泄漏；全部拒绝才通过。
4. 独立复核默认拒绝棘轮：新增一个未分类入口的模拟注入，确认棘轮红；不修改生产配置。
5. 输出 `docs/evidence/shared-instance/security-audit.json` 与 `docs/security/shared-instance-security-audit.md`；发现缺口按严重度列明并 file task，critical/high 未关闭则本任务保持未完成。
6. 审计在隔离实例执行，不触碰生产数据/端口，不重启生产。

## AC

- [ ] AC1：`node scripts/shared-instance/security-audit.mjs` 退出 0；真实隔离实例上执行全部攻击用例，输出 JSON 含每个入口/用例的预期、实际、副作用计数。
- [ ] AC2：Reader 的所有写入口尝试均被服务端拒绝（403/协议错误/连接关闭），且无副作用；覆盖 REST 写方法族、WS 写 type、MCP 写工具、远程/代理/隧道、文件写、terminal 输入、隐式启动。
- [ ] AC3：认证与会话：缺失/伪造/过期 cookie 与 token 拒绝；CSRF 缺失拒绝；他人 token 不能跨 Principal；撤权后旧 cookie/token/WS 立即失效；响应与日志不含密码/token/cookie 原文。
- [ ] AC4：默认拒绝棘轮独立复核：注入未分类入口时棘轮退出 1 并点名；真实仓库棘轮退出 0；审计脚本不 import 授权模块。
- [ ] AC5：发现处理：任何 critical/high 缺口已修复并有回归证据，或以独立任务 file 且本任务明确未完成；不得以“已知问题”关闭审计。
- [ ] AC6：`git diff --name-only develop...HEAD` 只列 `## Touches`；不修改产品运行时代码；不切换认证配置/不重启生产。

## DoD

- 真对象：审计脚本在隔离真实实例上运行；拒绝与副作用来自黑盒观测，不是读代码推断。
- 证据 JSON 可复跑，覆盖全部入口 family；未分类注入能让棘轮红。
- 无未关闭的 critical/high 发现；审计结论与任务状态一致。

## Touches

- tasks/shared-instance-independent-security-audit.md
- scripts/shared-instance/security-audit.mjs (new)
- docs/security/shared-instance-security-audit.md (new)
- docs/evidence/shared-instance/security-audit.json (new)
