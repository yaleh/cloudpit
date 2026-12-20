---
id: GOAL-072
title: Transcript Source Availability：provider transcript 可损失时的可访问性与读取事实
status: achieved
kind: goal
origin: 用户在 2026-12-20 的 Cloudpit 架构讨论中明确：完整 transcript 可损失，不优先引入冗余 transcript
  存储；优先保障仍可访问 transcript 的良好读取体验，并在 source 缺失、部分损坏或不可读时显式表达事实。
activatedAt: 2026-12-20T15:55:20.696Z
statusLog:
  - at: 2026-12-20T18:30:54.495Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

Cloudpit 的 provider transcript 由 Claude/Codex 等 provider 所有，auth.db 只保存 session index 和 provider mapping。GOAL-069 已经完成 semantic anchor、older-page loading、failure latch、Retry、reload/reactivation 和 stale response 的浏览稳定性；本目标不重开 GOAL-069，也不把 transcript 复制进 Cloudpit。剩余缺口是 source availability 语义：文件缺失、读取失败、部分损坏、分页期间变化和 provider capability 不可用不能被渲染成“空 transcript”，否则会把数据丢失与正常空页混为一谈。

## 范围

为 transcript history/read composition 增加 available、loading、partial、stale、missing、unavailable、unknown 等来源状态及 readErrors/source identity；保持现有 bounded paging、semantic anchor、older-history bar、Retry、reload/reactivation 和 stale-response 规则；在 provider source 消失或无法读取时保留 session index 但明确 source unavailable/missing；source 恢复后显式 Retry 能重新读取且不重复行。验收使用受控真实组合根和故障矩阵，不保存完整 transcript mirror。

## 非目标

不复制、备份、跨主机同步或归档完整 provider transcript；不把 digest、knowledge fact 或 case index 当 transcript；不全量读取或扩大 page size 掩盖 source failure；不重新设计 GOAL-069 的 viewport controller、scrub 或 older-page policy；不承诺 transcript 丢失后可恢复原始对话。

## 退出条件

- AC-551：来源状态 contract 能区分 available/loading/partial/stale/missing/unavailable/unknown，缺失或不可读 source 不返回为空 transcript。
- AC-552：删除、临时不可读、分页中修改、坏行、provider remap、restart、source reappear 故障矩阵保持 bounded、attributable、可显式 Retry 且无重复行。
- AC-553：真实 session history/read composition 回归保持 GOAL-069 的 anchor/loading/retry/reload 行为，并新增 source availability/readErrors，不产生 transcript 副本。

AC-551..AC-553 先以 draft 保留，待对应 carrier task 落地可执行测试载体后再逐条激活；Goal 本身保持 active，source 丢失时只能标记 unknown/missing，不能猜测内容。