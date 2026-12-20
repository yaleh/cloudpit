---
id: GOAL-073
title: Engineering Case Index：基于 digest、knowledge facts 与 Quay evidence 的增量可重建工程索引
status: achieved
kind: goal
origin: 用户在 2026-12-20 的 Cloudpit 架构讨论中确认：需要工程 case index，但 transcript
  可损失且不应复制；本目标复用 observation/session digest、knowledge_facts、Quay evidence 与
  GOAL-061 的 replayable snapshot 经验，建立结构化、可追溯、可重建的事实投影。
activatedAt: 2026-12-20T15:55:22.341Z
statusLog:
  - at: 2026-12-20T18:48:55.110Z
    from: active
    to: achieved
    actor: goal-driver
    reason: "I2: all ACs achieved + sufficiency covered"
---
## 背景

Cloudpit 已有 deterministic session digest、observed objects/revisions、versioned knowledge_facts、peer delivery correlation，以及已完成的 GOAL-061 task-history snapshot/evidence/report。当前缺少的是跨 session、task、goal、commit 和 evidence 的小型工程 case projection，而不是第二份 transcript 或自由文本 memory。索引必须区分历史上曾观察到的事实与当前 source 是否仍可复核。

## 范围

建立 verified_solution、failed_experiment、engineering_decision 三类 case，使用稳定 caseKey、status、sourceRefs、sourceRevision、sourceFingerprint、observedAt、task/goal/commit/test evidence refs；实现 deterministic source adapters、增量 cursor、full/incremental parity、source loss/stale/unknown 语义和只读 exact/prefix/substring/structured query。case 只保存结构化摘要和来源引用，不复制完整 provider transcript；source 消失时保留历史结构化事实但标明当前不可复核。先做结构化检索和固定 fixture benchmark，semantic embedding/ranking 另立后续 Goal。

## 非目标

不复制或归档 transcript；不把 case index 当 knowledge_facts 的替代品、Quay task graph 的替代品或 GOAL-061 report 的替代品；不保存无 provenance 的长摘要；不首版引入 embedding/vector database、跨 Cloudpit 聚合、完整 transcript search rewrite 或大 UI 页面；不在 source unknown/readErrors 时生成 verified 结论。

## 退出条件

- AC-554：case contract 通过稳定 identity、verified/candidate/superseded/stale/unknown、source revision/fingerprint/evidence 要求和 no-transcript-mirror 负控。
- AC-555：full/incremental rebuild 具备 deterministic adapters、idempotent ingest、successful-only cursor advance、等价结果和 source-loss 保留事实但标记不可复核。
- AC-556：只读查询支持结构化过滤并返回 source/evidence refs，source error 不能产生 verified 结果，固定 retrieval fixture 记录 recall/source correctness/stale rate/incremental cost。

AC-554..AC-556 先以 draft 保留，待对应 carrier task 落地可执行测试载体后再逐条激活；Goal 本身保持 active。