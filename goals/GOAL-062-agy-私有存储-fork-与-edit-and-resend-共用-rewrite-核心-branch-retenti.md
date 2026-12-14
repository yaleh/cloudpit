---
id: GOAL-062
title: agy 私有存储 fork — 与 edit-and-resend 共用 rewrite 核心，branch retention 保留源会话
status: achieved
kind: goal
origin: 2026-12-14 本会话基于用户对 agy 重发动作的 subagent 限制说明、现有 private-store edit 事务与旧
  session/fork 死代码的只读核对；用户授权创建并激活 GOAL-062。
activatedAt: 2026-12-14T07:25:08.624Z
statusLog:
  - at: 2026-12-14T07:25:08.624Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-14T16:07:26.319Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

agy 的“重发”动作（编辑历史 user message 重发、或 fork）在会话历史含 subagent 调用时不可用。原因不是 transcript 投影单层，而是 native session/fork 是 split store：child transcript 只有 fork 后的 suffix，保留前缀（含 subagent 调用/引用）留在 parent/child 私有 SQLite，agy 自己的 resend/load 无法重建完整上下文。当前 edit-and-resend 已改用 app-owned private-store 事务（agy-session-history-edit.service.ts），能保留前缀 subagent/checkpoint 并截断 tail。fork 应与 edit-and-resend 共用同一 private-store rewrite 核心，只把“原会话数据留存”参数化。

## 范围

- 抽取共享 rewrite 核心：`RewriteCut`（replace-user-step / keep-through-turn）与 `RewriteRetention`（in-place / branch），edit 路径保持字节级行为。
- branch retention：`session/new` 分配 target provider id，复制源私有存储（SQLite、transcript、chunks、gen_metadata、parent_references、subagent 记录）到 target，在 target 上按 turn 边界截断，源会话不动。
- fork-specific summary/FTS/verify：无 replacement row；tail 文本在所有 surface 为 0；前缀 subagent/checkpoint 保留；target 自包含。
- `AgyForkProvider implements IProviderFork` + anchor collector（每轮最后一个 assistant 文本行；running 扣最后一轮；中断轮无锚点）。
- 新 app session：provider id、jsonl_path、forked_from_session_id、model/effort/permission/lifecycle/service_profile 复制；不写 session_edit_fork_sources；不 retired 源。
- 真实 1.5.30 subagent/checkpoint 验收；capability 在全部通过后翻 true；更新过时注释/descriptor/能力测试；清理旧 ACP session/fork 死代码。

## 非目标

- 不使用 native ACP session/fork 作为产品 fork 路径；它保留 split-store 限制。
- 不在 subagent 会话之外做降级；不把 subagent 历史排除在 fork 之外。
- 不做 workspace 文件回滚；不做全局多级 projection；不做旧 ACP fork service 的产品接线。
- 不在 capability 翻 true 前声称 fork 可用；不把 fake-only 绿当完成。

## 退出条件

- AC-504：共享 private-store rewrite 核心（cut/retention 参数化）落地，edit-and-resend 字节级行为不变，专用 core 测试通过。
- AC-505：branch retention 在 subagent/checkpoint 会话上复制源私有存储到新 provider id，按 turn 边界截断 target，源会话不变，前缀 subagent/checkpoint 保留，tail 文本在所有 surface 为 0，target FTS/integrity/reload 通过。
- AC-506：AgyForkProvider + anchor collector + 新 app session（profile/model/mode）落地；fork 按钮条件满足；capability 仍为 false 直到真实 app 验收。
- AC-507：真实 agy 1.5.30 隔离 app 的两轮 subagent/checkpoint 会话完成 fork 验收（新会话只含第一轮、追问只基于第一轮、搜索/token/reload/二次 fork、源 sha 不变）；capability 翻 true 并更新过时注释/descriptor/能力测试。
- AC-508：旧 ACP `session/fork` 死代码退役——产品 fork 路径（`sessionsService.forkSessionById` → `AgyProvider.fork` → private-store branch 核）零 `session/fork` 帧，旧 `agy-edit-fork.service.ts` / `AgyAcpClient.forkSession` 移除或标 experiment-only 且不被产品模块导入；同一测试以 fake ACP 证明帧数为 0，`AgyAcpClient.forkSession` 删除或仅被 experiment-only 模块引用；legacy `session_edit_fork_sources` 读取路径可保留。

五条 AC 同时 achieved 且充分性判官 covered，目标才 achieved；任一红/not-evaluated/超时保持 active。AC-507 依赖真实 agy 与凭据，未具备时保持 active。