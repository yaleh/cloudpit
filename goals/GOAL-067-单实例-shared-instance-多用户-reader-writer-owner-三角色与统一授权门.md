---
id: GOAL-067
title: 单实例 Shared Instance 多用户：Reader/Writer/Owner 三角色与统一授权门
status: achieved
kind: goal
origin: 用户 yale 2026-12-18 明确同意创建并激活单实例 Shared Instance 多用户 Goal：Reader
  只读、Writer 现有操作、Owner 账号权限；统一 Principal/Capability/Authorization Gate；不做项目
  ACL/Workspace/多租户/Pitlane；单用户默认不变，shared-instance 显式启用。
activatedAt: 2026-12-18T00:03:41.907Z
statusLog:
  - at: 2026-12-19T07:25:49.180Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

用户 yale 2026-12-18 明确同意创建并激活单实例 Shared Instance 多用户 Goal。默认单用户行为不变；shared-instance 必须显式启用。

## 范围

- Reader：浏览项目、会话、历史 transcript、实时输出及必要元数据；所有写操作服务端拒绝。
- Writer：保留现有项目/会话/消息操作；不能管理账号或提权。
- Owner：管理本地账号、角色、禁用/吊销；拥有 Writer 能力。
- 本地账号：密码安全哈希、Cookie/CSRF、CLI/MCP token 绑定 Principal；吊销/降权下一请求即时生效。
- 统一 Principal/Capability/Authorization Gate：REST、WS、MCP、代理、文件、terminal、端口转发、隐式启动全部按操作语义分类；Reader 显式白名单；未分类默认拒绝。
- 独立 append-only 账本：actor、role、capability、target、result、timestamp；审批不重复。
- 证据：每项以真实测试/读数收盘；计划、会话记录、UI 隐藏不算证据。

## 非目标

- 不做项目 ACL、Workspace、多租户、组织/团队、Pitlane 或跨实例共享。
- 不改变单用户默认模式；不要求现有安装登录或配置角色。
- 不把 Reader 限制做成仅前端隐藏；服务端必须拒绝。
- 本 Goal 创建动作不实现功能、不重启生产。

## 退出条件

AC-532..AC-540 全部 achieved，且 MU-01..MU-12 按依赖完成。任一未通过保持 active；合并、计划、会话记录都不算证据。

- AC-532 三角色同时登录与会话隔离。
- AC-533 Reader 浏览项目/会话/历史/实时输出/元数据，所有写入口服务端拒绝。
- AC-534 Writer 保留现有能力，不能管理账号/角色。
- AC-535 禁用/吊销后 cookie、CLI/MCP token、WS 即时失效。
- AC-536 并发多用户不丢消息、不重复审批、撤销竞态安全。
- AC-537 操作与审批可追溯，独立 append-only 账本。
- AC-538 单用户默认模式无回归。
- AC-539 未分类操作默认拒绝，新入口未分类即红。
- AC-540 全套测试 + 真实多浏览器 E2E。

## 12 项任务与依赖

- MU-01 源码入口审计（无依赖；初始唯一 ready）。
- MU-02 权限契约与默认拒绝棘轮（依赖 MU-01）。
- MU-03 本地账户认证、Cookie/CSRF、CLI/MCP token 绑定与即时撤权（依赖 MU-02）。
- MU-04 REST 授权（依赖 MU-02、MU-03）。
- MU-05 WebSocket 授权（依赖 MU-02、MU-03）。
- MU-06 MCP/远程/代理/文件/terminal/端口转发/隐式启动入口授权（依赖 MU-02、MU-03）。
- MU-07 登录/用户管理 UI（依赖 MU-03）。
- MU-08 Reader 只读 UI（依赖 MU-02、MU-03）。
- MU-09 消息审批/操作归属独立账本（依赖 MU-02、MU-03）。
- MU-10 并发验证（依赖 MU-09，以及必要的 MU-04、MU-05）。
- MU-11 独立安全审计（依赖 MU-04..MU-10）。
- MU-12 兼容/文档/真实多浏览器 E2E 与全套验收（依赖 MU-11）。

## 运行规则

- 初始只将 MU-01 置 ready；其余任务在依赖未完成前保持 todo，依赖满足后由 promotion/driver 机械晋升。
- 每项任务正文 AC 是执行判据；Goal AC 是独立验收面，两者都要真实读数。
- 统一 gate 是唯一权限入口；禁止在路由/WS/MCP/代理中复制权限判断。
- 任何新入口未分类即默认拒绝并由棘轮判红。
- 单用户模式是黄金基准：新增登录/角色/CSRF 要求必须显式限定在 shared-instance。