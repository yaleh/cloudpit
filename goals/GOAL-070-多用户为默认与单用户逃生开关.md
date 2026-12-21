---
id: GOAL-070
title: 多用户为默认与单用户逃生开关
status: active
kind: goal
origin: 用户 yale 2026-12-20 决定：完全套用多用户并取代单用户；不做按用户的项目/会话可见性隔离。模型是「共享工作区 +
  Reader/Writer/Owner 角色门」，只有个人状态（token、凭据、草稿、偏好、通知）按账号隔离；不引入项目 ACL、租户、工作区或
  Pitlane。
activatedAt: 2026-12-21T08:29:31.642Z
statusLog:
  - at: 2026-12-21T08:29:31.642Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
---
## 背景

用户 yale 2026-12-20 决定把多用户从「显式 opt-in」改为默认，并把单用户保留为至少一个 release 的逃生开关。
此前的 GOAL-067 明确以「单用户默认不变」为非目标，其 AC-538 钉死单用户默认无回归；本 Goal 是该决定的后继，
由 ADR-008 声明对 GOAL-067 AC-538 及其单用户默认非目标的取代。GOAL-067 的记录不被编辑。

2026-12-21 核对（本记录更新）：

- 任务库中 tasks 1-6 均已是 `done`（正文旧描述里的 task 3/4 `todo`、task 5/6 `ready` 已过期）。
- 退出条件 1 的判据实测 **4/4 pass**：`client endpoints=222 backlog=24 unresolved=8`；`APP_UI_BACKLOG` 与
  `SETTINGS_BACKLOG` 为空，24 条剩余全部属于显式 `deny` 组。
- 运行时仍把 unset 解析为单用户（`server/modules/auth/shared-instance/mode.ts`）；默认翻转本体已于
  2026-12-21 立案为 `gap-shared-instance-multiuser-default-flip`。
- 2026-12-20 记录的「生产跑在陈旧构建上、consent 失败由兄弟任务修复」保留为历史背景；本 Goal 不据此执行
  任何生产动作。

## 范围

- 默认：`SHARED_INSTANCE` unset/空/未知 ⇒ 多用户；显式 `1`/`true` ⇒ 多用户；显式 `0`/`false` ⇒ 单用户逃生开关，
  至少保留一个 release。
- 角色：共享工作区 + Reader（浏览）/Writer（现有项目与会话操作）/Owner（账号、角色、吊销）三角色，统一
  Principal/Capability/Authorization Gate；未分类操作默认拒绝。
- 个人状态隔离：CLI/MCP token、OAuth grants、凭据、草稿、偏好、通知按账号隔离；项目、会话、历史 transcript、
  实时输出对三角色共享（按角色能力，而不是按用户）。
- 启动前置：多用户模式启动必须 fail closed，除非 (a) `DATABASE_PATH` 可读且迁移已应用，(b) 至少存在一个
  active Owner；失败信息必须给出 provision 命令。
- 会话签名：必须要求显式的 `SHARED_INSTANCE_SESSION_SECRET`，不得回落到 `JWT_SECRET`。
- 迁移与回滚：数据库只做加列；备份 `~/.cloudpit/auth.db` 及其 `-wal`/`-shm`；构建；维护窗口重启；验证
  Owner/Writer/Reader 的登录、WebSocket、MCP、consent 与 Settings；回滚 `SHARED_INSTANCE=0` + 重启，并在
  隔离实例上演练。
- 文档：`docs/security/shared-instance.md`、`docs/operations/shared-instance.md` 与 README 的默认值表。

## 非目标

- **不做项目/会话 ACL**：没有按用户、按项目或按会话的可见性；共享是决定，不是缺口。
- **不做租户隔离**：没有 tenant、workspace、组织/团队、Pitlane 或跨实例共享。
- 不把 Reader 限制做成仅前端隐藏；服务端必须拒绝。
- 不在本 Goal 的记录里直接修改运行时代码、不重启生产；实现由执行任务承担。
- 不删除单用户逃生路径：至少一个 release 内 `SHARED_INSTANCE=0` 必须可用。

## 退出条件

1. **客户端端点积压归零或全部有主**：`SHARED_INSTANCE_CLIENT_ENDPOINT_BACKLOG` 中 `APP_UI`/`SETTINGS` 的条目
   要么已分类，要么每条都明确 `hide`/`deny`（或指向一个 owner 任务）。判据：
   `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-client-endpoint-coverage.test.ts`。
   **2026-12-21 读数：4/4 pass；APP_UI/SETTINGS 积压为空；剩余 24 条为显式 deny。** 提供任务：task 1（done）。
2. **OAuth consent 与 connected-app 面已分类**：consent/decision、自有 grants/tokens 为本人 self-service，
   client 管理为 Owner。提供任务：task 2（done）。
3. **非 Settings 的应用 UI REST 面按角色可用或隐藏**：architecture、cockpit cards、git、worktrees、observation、
   plugins、browser-use；没有项目/会话 ACL；`operation=null` 的默认拒绝保留。提供任务：task 3（done）。
4. **Settings REST 面按角色可用或隐藏**：personal（每个角色）、provider（Writer/Owner）、instance（Owner）
   逐域分类，隐藏面不得继续发请求。提供任务：task 4（done）。
5. **Settings 角色可见性与请求一致**：personal/provider/instance 三个 tab 组的可见性与服务端判定一致。
   提供任务：task 5（done，见修正说明）。**task 5 当年钉死的「单用户看到全部 17 个 tab（含
   `sharedInstanceUsers`）」是本次报告的空 tab 回归，已由 `gap-shared-instance-single-user-users-tab`（T1）
   取代；task 5 的其余矩阵结论不变。**
6. **真实隔离 MCP 浏览器可用**：用户可把自己的当前账号与角色交给一个隔离 headless MCP profile，不复制长期
   cookie/JWT、不提权。提供任务：task 6（done）。
7. **默认翻转本体**：unset ⇒ 多用户、显式 `SHARED_INSTANCE_SESSION_SECRET`、至少一个 active Owner 的
   fail-closed 前置、legacy JWT 仅作为逃生路径或退役。提供任务：
   `gap-shared-instance-multiuser-default-flip`（2026-12-21 立案；`depends_on` tasks 1-6 + T1-T4，且第 1 条
   的闸满足）。
8. **生产 rollout 与回滚演练**：维护窗口重启（含 shared-PGID 子会话终止警告）、三角色登录/WS/MCP/consent/
   Settings 验证、隔离实例上的 `SHARED_INSTANCE=0` 回滚证据。提供任务：
   `gap-shared-instance-default-flip-rollout`（2026-12-21 立案；依赖第 7 条）。

## 执行任务（tasks 1-6，均已 done）

1. `gap-shared-instance-client-endpoint-inventory-parity`（done）— 客户端端点 census，让未分类的 client 调用
   可见，并维护 `SHARED_INSTANCE_CLIENT_ENDPOINT_BACKLOG`。
2. `gap-shared-instance-oauth-consent-and-app-surfaces-inventory`（done）— OAuth consent 与 connected-app
   REST inventory 分类。
3. `gap-shared-instance-app-ui-rest-parity`（done）— 非 Settings 应用 UI REST parity。
4. `gap-shared-instance-settings-rest-parity`（done）— Settings REST parity。
5. `gap-shared-instance-settings-role-visibility`（done）— Settings 角色可见性与隐藏面零请求；其单用户
   17-tab pin 由 T1 修正。
6. `gap-shared-instance-live-mcp-browser-session`（done）— 用户授权的隔离 headless MCP 浏览器会话。

## 后续前置任务（T1-T4，2026-12-21 立案）

这四项是退出条件 7 的代码前置与 task 5 的修正；未完成前不得把默认翻转本体置为 done。

1. `gap-shared-instance-single-user-users-tab`（T1）— 单用户隐藏 Users & Roles，更新单用户 16 / Owner 17
   的可见性 pin 与单用户 e2e 列表。它取代 task 5 的单用户 17-tab 判据。
2. `gap-shared-instance-explicit-session-secret`（T2）— 显式 `SHARED_INSTANCE_SESSION_SECRET`，去除
   `JWT_SECRET` fallback；缺失即 fail closed。
3. `gap-shared-instance-owner-startup-preflight`（T3，依赖 T2）— 启动时校验 DB 可读 + 至少一个 active Owner；
   失败时给出 provision 命令且不监听端口。
4. `gap-shared-instance-legacy-jwt-escape-only`（T4，依赖 T2、T3）— legacy JWT register/login/refresh 仅在
   `SHARED_INSTANCE=0` 下挂载；多用户下 404。

## 默认翻转与 rollout 任务

- `gap-shared-instance-multiuser-default-flip`（第 7 条）— 翻转 `mode.ts` 默认、更新文档/ADR/测试；
  红先行判据为 unset ⇒ 多用户、显式 secret、active-Owner preflight、legacy JWT 404。
- `gap-shared-instance-default-flip-rollout`（第 8 条）— 生产 rollout 与隔离回滚演练；生产证据由人提供，
  未提供前任务不得 done。

## 客户端端点积压闸

默认翻转前，客户端端点积压必须满足以下之一：

- `APP_UI` 与 `SETTINGS` 两组条目全部被分类（积压为空）；或
- 每条剩余条目都显式标为 `hide` 或 `deny`，或指向一个仍 open 的 owner 任务，且该 owner 任务已被本 Goal 的
  第 1 条判据点名。

`deny` 组的条目本来就是显式拒绝决定，不需要新增 owner。任何变成已分类的条目必须从积压中删除，否则 census
判据会红；任何新增的未分类 client 调用必须有条目，否则同样红。

**2026-12-21 实测**：`client endpoints=222 backlog=24 unresolved=8`；`APP_UI_BACKLOG=[]`、
`SETTINGS_BACKLOG=[]`，24 条全部为 `DENY_BACKLOG`；判据 4/4 pass。闸当前满足。

## 运行规则

- **激活闸**（满足后可由人授权把本 Goal 置为 `active`）：tasks 1-6 done；第 1 条积压判据绿；T1-T4 已立案
  并有明确 owner；`gap-shared-instance-multiuser-default-flip` 与
  `gap-shared-instance-default-flip-rollout` 已立案。
- **达成闸**（只有满足后才能裁定 `achieved`）：第 7 条翻转本体 done 且其 AC 有真实读数；第 8 条 rollout/
  回滚演练 done 且有证据；本 Goal 名下的 AC 记录全部通过；单用户逃生开关的回归判据仍绿。
- 激活与 `achieved` 都由人/独立审计裁定；执行器不得单方面激活或达成。`achieved` 只按本 Goal 自己的
  退出条件与 AC 判定，不因子任务状态或 merge 状态自动成立。
- 默认翻转本体立案后必须先落红先行判据（unset ⇒ 多用户、显式 secret、owner preflight、legacy JWT 404），
  再改运行时代码。
- 单用户是至少一个 release 的逃生开关：`SHARED_INSTANCE=0` 的路径必须有回归判据，不能被当成已退役代码删除。
- 任何新入口未分类即默认拒绝；统一 gate 是唯一权限入口，禁止在路由/WS/MCP/代理中复制权限判断。

## 已知限制

- 生产当前是否已与构建产物/源码 HEAD 一致，必须由 rollout 任务在维护窗口前重新核对；本 Goal 不假设它已一致。
- `cloudpit-server` 与其全部子会话共享一个 PGID；维护窗口重启会终止子会话，runbook 必须提前警告。
- legacy JWT register/login/refresh 在多用户下的挂载由 T4 关闭；无论最终处置是逃生专用还是退役，它都不得
  铸造一个多用户 gate 会接受的凭据。
- 单用户逃生开关只保留至少一个 release；退役本身需要新的 ADR/Goal，不在本次翻转里删除。