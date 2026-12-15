---
id: GOAL-063
title: Provider 与会话生命周期的对象所有权
status: achieved
kind: goal
origin: User request to operationalize
  docs/architecture/07-provider-session-object-ownership.md as an active Quay
  goal with implementation tasks.
activatedAt: 2026-12-15T03:19:43.731Z
statusLog:
  - at: 2026-12-15T03:19:43.731Z
    from: draft
    to: active
    actor: goal-cli
    reason: ""
  - at: 2026-12-15T05:55:38.530Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 范围

本目标按 app Session 身份与 coding-agent provider 变化边界收敛对象所有权，不要求机械地把无状态函数改成 class。

- AC-509：统一单会话与批量 archive/delete 的 disposal 策略，由 SessionExecution 协调 Run 与 Host，不复制二者状态。
- AC-510：把 provider transcript roots、owner scope、artifact matching 与 indexing 放到 provider-owned session artifact 策略；保留 DSH 授权隔离。
- AC-511：把 provider launch/profile metadata 与 transcript search parsing 迁到注册能力；保留不支持能力的显式行为。
- AC-512：统一 provider descriptor/capability composition，并在 composition root 显式注入 host driver 生命周期依赖。
- AC-513：将客户端 transcript/activity/replay/delivery facts 收敛到 session-keyed controller/store；WebSocket 仍为 app-scoped，viewport state 独立。
- AC-514：用架构契约、文档对齐、无环导入与 before/after 结构读数证明 ownership 改善，不放宽 ratchet。

明确不在范围内：provider-specific security/owner policy 的泛化弱化；逐函数改写为类；改变 app/native session ID 协议；删除 RunRegistry 或 HostFleet 作为不同状态所有者。

## 退出条件

- AC-509 通过：单条与批量会话销毁/归档都走一个执行生命周期策略；idle、per-run、resident-host 和 host-close-failure 路径有契约测试，活动资源不会被静默遗留。
- AC-510 通过：同步和 watcher 使用 provider-owned artifact 策略；DSH owner scope 与授权负控保持有效，共享服务只编排通用扫描与持久化。
- AC-511 通过：launch metadata 与 transcript search 按 provider capability 分派；Agy profile binding 保持，未支持能力显式返回，不增加共享 provider-name dispatch。
- AC-512 通过：ProviderRegistry 的 typed descriptor 是执行能力的单一来源；host driver 的生命周期依赖由组合根注入并有 provider conformance 覆盖。
- AC-513 通过：客户端 session facts 以稳定 app session ID 为键并由一个 session workspace owner 写入；应用 socket 仍共享，滚动/视口 owner 分离。
- AC-514 通过：app/native identity、session_created swallowing 与 frame rewrite 契约未变；相关 provider/import-cycle/architecture ratchets 全过且不加宽；至少一个目标包的递归规模或 fan-out 有可复核下降；架构/provider/handoff 文档与实现一致。

## 验证约定

各 AC 的专用测试载体必须先红后绿，并在对应任务落地。goal achieved 只依据这些 AC 的实测 evidence，不依据任务状态、计划完成或代码合并。