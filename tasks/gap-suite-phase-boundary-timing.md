---
id: gap-suite-phase-boundary-timing
title: suite 阶段边界计时：记录 server 收尾与 e2e 实际启动之间的时间段
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

最近完整 suite 记录显示，server 测试全部结束后到 `e2e/session-lifecycle-scenario.spec.ts` 实际启动前存在约 43–44 秒的空档，但当前没有 server 结果收集循环的边界时间，无法判断耗时属于循环还是其他等待。本任务只增加可关联的阶段时间读数，不改变 suite 的调度、测试判定或输出契约。

在 `scripts/test.sh` 中记录四个时间点：server 的 `wait` 返回后、结果收集循环开始前、结果收集循环结束后，以及 e2e 命令实际开始处。每条 stderr 事件包含同一 suite run ID、稳定事件名和毫秒时间戳。stdout 的 `__PERFILE__` 行保持逐字形状不变。

<!-- dedup-ref -->相关但不同：`gap-suite-server-dispatch-longest-first-and-parallel-static-stages`（done）改变 server 派发顺序和静态阶段并发；本任务只观测收尾到 e2e 启动的时间边界，不调整调度策略。

## AC

- [x] `bash -n scripts/test.sh` 退出码为 0，且脚本在四个指定控制流位置分别输出阶段事件到 stderr，事件包含同一 run ID、事件名及毫秒时间戳。
- [x] `QUAY_TEST_STOP_AFTER=e2e QUAY_TEST_E2E_CMD=true bash scripts/test.sh` 的 e2e 实际启动事件出现在 stderr，带合法 run ID 和毫秒时间戳；该运行仍以 0 退出并记录既有 e2e `__PERFILE__` 行。
- [x] 将一次完整运行的 stdout 交给既有锚定 per-file 行形状检查时，所有 `__PERFILE__` 行仍匹配原契约；阶段事件不得出现在 stdout，也不得改变通过/失败计数。

## DoD

真实落地标准是四个边界读数能在同一完整 suite run 中关联到同一 run ID，并可与该轮 per-file 及 e2e 记录对读。阶段诊断写到 stderr；不以新增日志或时间点改变测试调度、判定、`__PERFILE__` 输出格式或 e2e 红绿语义。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务只在 scripts/test.sh 增加 stderr 阶段计时事件并在既有测试文件加对应判据，未移动 src/server 模块或分层边界，故 L_D/L_G 架构读数不因本次改动变化。

## Touches

- scripts/test.sh
- server/shared/tests/quay-test-script.test.ts
- tasks/gap-suite-phase-boundary-timing.md