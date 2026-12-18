---
id: GOAL-067
title: 单实例 Shared Instance 多用户：Reader/Writer/Owner 三角色与统一授权门
status: active
kind: goal
origin: 用户 yale 2026-12-18 明确同意创建并激活单实例 Shared Instance 多用户 Goal：Reader
  只读、Writer 现有操作、Owner 账号权限；统一 Principal/Capability/Authorization Gate；不做项目
  ACL/Workspace/多租户/Pitlane；单用户默认不变，shared-instance 显式启用。
activatedAt: 2026-12-18T00:03:41.907Z
---
## 背景

用户 yale 于 2026-12-18 明确同意创建并激活单实例 Shared Instance 多用户 Goal。Cloudpit 当前默认是单用户；本 Goal 在不改变单用户默认行为的前提下，为同一 Cloudpit 实例增加显式启用的多用户模式：本地账号、Reader/Writer/Owner 三种角色、统一 Principal/Capability/Authorization Gate，以及 REST、WebSocket、MCP、代理、文件、terminal、端口转发、隐式启动等入口的一致授权。

## 范围

- 单实例 Shared Instance：同一个 Cloudpit 实例内多个本地账号并发使用；默认单用户模式保持不变，shared-instance 必须显式启用。
- 角色：
  - Reader：仅浏览项目、会话、历史 transcript、实时输出及必要元数据；所有写操作拒绝。
  - Writer：保留现有项目/会话/消息等操作能力；不能管理账号或提升权限。
  - Owner：管理本地账号、角色、禁用/吊销和权限；拥有 Writer 能力。
- 本地账号：用户名 + 密码安全哈希；Cookie/CSRF；CLI/MCP token 绑定到具体 Principal；吊销/降权在下一次请求即时生效。
- 统一授权门：所有入口按操作语义分类，Reader 使用显式白名单；未分类操作默认拒绝；不得由 UI 单独承担权限。
- 可追溯：所有授权/变更/审批决策进入独立 append-only 账本，记录 actor、role、capability、target、result、timestamp；审批不得重复。
- 证据：每个任务以真实测试/读数收盘；计划、会话记录、UI 隐藏不算证据。

## 非目标

- 不做项目级 ACL、Workspace、多租户、组织/团队、Pitlane 或跨实例共享。
- 不改变默认单用户模式，不要求现有单用户安装登录或配置角色。
- 不把 Reader 限制实现成仅前端隐藏控件；服务端必须拒绝。
- 不新增项目 ACL/Workspace 作为“以后再说”的隐式依赖；本 Goal 不包含这些概念。
- 不在本 Goal 的创建动作里实现功能或重启生产；功能由 12 个任务实施。

## 退出条件

Goal 只有在 AC-532..AC-540 全部 achieved 且 12 个任务按依赖完成后才可 achieved。任一 AC 未通过时保持 active；合并、计划、会话记录都不算证据。未分类入口默认拒绝必须由棘轮持续保证；单用户模式必须无回归。

### AC 映射

- AC-532：三角色同时登录与会话隔离。
- AC-533：Reader 可浏览项目/会话/历史 transcript/实时输出/元数据，且所有写入口被服务端拒绝。
- AC-534：Writer 保留现有能力，不能管理账号/角色。
- AC-535：禁用/吊销后 cookie、CLI token、MCP token、WS 即时失效。
- AC-536：并发多用户不丢消息、不重复审批，撤销竞态安全。
- AC-537：操作与审批可追溯，独立 append-only 账本。
- AC-538：单用户默认模式无回归。
- AC-539：未分类操作默认拒绝，新入口未分类即红。
- AC-540：全套测试 + 真实多浏览器 E2E。

## 12 项任务与依赖

- MU-01 源码入口审计（无依赖；初始唯一 ready）。
- MU-02 权限契约与默认拒绝棘轮（依赖 MU-01）。
- MU-03 本地账户认证、Cookie/CSRF 与即时撤权（依赖 MU-02）。
- MU-04 REST 授权（依赖 MU-02、MU-03）。
- MU-05 WebSocket 授权（依赖 MU-02、MU-03）。
- MU-06 MCP/远程/代理入口授权（依赖 MU-02、MU-03）。
- MU-07 登录/用户管理 UI（依赖 MU-03）。
- MU-08 只读 UI（依赖 MU-02、MU-03）。
- MU-09 消息审批/操作归属独立账本（依赖 MU-02、MU-03）。
- MU-10 并发验证（依赖 MU-09，以及必要的 MU-04、MU-05）。
- MU-11 独立安全审计（依赖 MU-04..MU-10）。
- MU-12 兼容/文档/真实多浏览器 E2E 与全套验收（依赖 MU-11）。

## 运行规则

- 初始只将 MU-01 置 ready；其余任务在依赖未完成前保持 todo，依赖满足后由 promotion/driver 机械晋升。
- 每个任务正文的 AC 是执行判据；Goal AC 是独立验收面，两者都必须有真实读数。
- 统一授权门是唯一权限入口；禁止在路由/WS/MCP/代理中各自复制权限判断。
- 任何新 REST/WS/MCP/代理/文件/terminal/端口转发/隐式启动入口若未分类，默认拒绝并触发棘轮红。
- 单用户模式是黄金基准：任何新增登录/角色/CSRF 要求都必须显式限定在 shared-instance 模式。