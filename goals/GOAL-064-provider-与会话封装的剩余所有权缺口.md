---
id: GOAL-064
title: Provider 与会话封装的剩余所有权缺口
status: achieved
kind: goal
origin: User request (2026-12-15) to analyze the shipped provider/session
  ownership work against
  docs/architecture/07-provider-session-object-ownership.md and file the
  remaining encapsulation gaps as a goal with executable criteria.
activatedAt: 2026-12-15T05:47:17.633Z
statusLog:
  - at: 2026-12-15T11:21:07.628Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

GOAL-063 把 provider 变化面与会话销毁策略落成 provider-owned strategy，并用 AC-509..AC-514 的行为判据证明。只读复核（2026-12-15，author 8f2b4fe4a 与 closeout 分支 996a9102e）发现仍有七类封装缺口，它们都不在 GOAL-063 的六条 AC 内，却直接决定「新增一个 provider 或一种会话转换要改几处」：

1. 会话级转换只统一了 dispose。start（provider-runtime.service.ts run + sessionHostManager.trackPerRunTurn）、interrupt（chat-control.service.ts abort）、changeMode（sessions.service.ts switchSessionLifecycleMode）仍各自实现顺序与失败语义，违反 07 的 invariant 3。
2. provider 注册面仍是四张表：静态能力矩阵、实现表、冻结的 launch metadata 表、冻结的 conversation search 表；descriptor 只是读模型，新增 provider 仍要改多处。
3. 能力查询类型不诚实：getProviderCapabilities 对运行时注册的 debug 返回 undefined 却声明为全量，switchSessionLifecycleMode 会抛 TypeError 而不是 409。
4. owner scope 用可选字段表达，process 与 owner 两种 scope 可互换，DB 层继续按 provider 名选 SQL。
5. artifact strategy 的「未安装」与「strategy 抛错」被同一个 catch 吞成「无 root」，DSH owner root 会静默消失。
6. 客户端状态簇未真正下降：chatSessionController 仍有 8 个 hooks.useState + 14 个 hooks.useRef，而棘轮只数标识符调用，属性访问形式读数为 0。
7. 架构棘轮基线高于实测：providerNameBranches 13→2、lineBudget 314842→314710、session-host-manager 1750→1747，留下回归余量。

## 范围

- AC-515：start / interrupt / changeMode / dispose 由一个 SessionExecution 协调者决定顺序与失败语义，Run 与 ProcessHost 仍是各自 owner，不复制状态。
- AC-516：provider 的 launch metadata 与 conversation search 作为 IProvider 可选 facet 挂载；共享冻结表删除或降为派生视图；新增 provider 只需一处注册。
- AC-517：能力查询对运行时注册 provider 返回可缺席，debug 会话切生命周期模式返回显式 409 而非 TypeError。
- AC-518：owner scope 用判别联合表达（owner | process），未知 provider fail-closed，DB 层取布尔而 SQL 文本保持显式。
- AC-519：artifact strategy 的「未安装」与「故障」分离，strategy 抛错不得静默变成「无 root」。
- AC-520：客户端状态簇真实下降，且架构棘轮能看见 hooks.useState / hooks.useRef 形式的调用。
- AC-521：陈旧架构棘轮基线按实测下调，并加 freshness 判据防止再次漂高。

## 非目标

- 不把无状态解析/映射函数改成 class（07 明确）。
- 不合并 Run 与 ProcessHost 的状态，不把 socket 当 run 的属主。
- 不弱化 DSH 授权与 owner 隔离；不改 app/native session 身份与 session_created 吞帧契约。
- 不为过棘轮加宽任何基线；不允许以 --force 激活尚无判据载体的 AC。
- 不迁移 Git commit-message 的 provider 选择与 MCP search 的 provider allow-list（GOAL-063 已明确留作独立集成边界）。

## 退出条件

- AC-515 通过：session-execution-coordinator.test.ts 裸命令 exit 0，覆盖 idle、active per-run、resident host、host-close-failure 四臂与「mode change 失败不写 row」负控；Run/Host 无状态复制。
- AC-516 通过：provider-registration-single-surface.test.ts 证明每个已注册 provider 的 launch/search/artifact/hostDriver 来自自身对象，共享模块无冻结表；provider-launch-search-owner.test.ts 与 import-cycle 判据保持绿。
- AC-517 通过：provider-capability-lookup-soundness.test.ts 证明 debug 会话切模式得到 409，已注册 provider 仍读到自身行，且 typecheck 无剩余不健全解引用。
- AC-518 通过：provider-owner-scope-contract.test.ts 证明 process/owner scope 不可互换（编译期 + 运行时拒绝），未知 provider 不静默落成 none，DSH owner 隔离负控仍绿。
- AC-519 通过：provider-artifact-strategy-failure.test.ts 证明抛错被报告/传播而非读成空列表，未安装场景仍返回进程默认 root。
- AC-520 通过：hook-state-instrument-visibility.test.ts 证明棘轮识别属性访问形式的 hook 调用，chatSessionController 读数被如实报告，基线未加宽。
- AC-521 通过：architecture-ratchet-pin-freshness.test.ts 证明目标条目的 pin 等于实测，合成 +1 会红；architecture-ratchet.test.ts 保持绿。
