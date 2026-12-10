---
id: gap-suite-e2e-gap-attribution
title: suite e2e 空档归因：用至少三轮完整运行拆分阶段等待与结果收集耗时
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-suite-phase-boundary-timing
  - gap-suite-phase-timing-regression-tests
---
## Proposal

埋点和确定性回归测试落地后，使用至少三轮完整 suite 的真实记录，将 `wait` 返回至 e2e 实际启动之间的间隔拆成可复核的三段：`wait→结果收集开始`、`结果收集开始→结果收集结束`、`结果收集结束→e2e 实际开始`。本任务只负责实测与归因，不预设结果收集循环的时长上限，也不以超出某个阈值判任务失败。

三轮均须是完整 suite 运行，且阶段事件、suite run ID、每轮 e2e per-file 记录可相互对读。保存每轮 run ID、代码树 SHA、suite 完成状态、四个原始时间戳、三段计算值及所用记录路径；同时核对三段之和与 `wait 返回→e2e 实际开始` 总间隔在时间戳精度误差内一致。另从每轮 per-file 区间确认这段时间的活动测试文件数，避免把“最后一项完成到 e2e 启动”误当成全局空闲。

<!-- dedup-ref -->本任务依赖 `gap-suite-phase-boundary-timing` 提供的边界事件和 `gap-suite-phase-timing-regression-tests` 对事件契约的保护；它交付的是三轮真实运行证据，不重复实现埋点或测试。

## AC

- [ ] 至少三轮不同 run ID 的完整 suite 记录可读；每轮 `plannedFiles` 与 `terminalFiles` 满足完整判定、状态为完成，并含 `e2e/session-lifecycle-scenario.spec.ts` 的 per-file 记录。
- [ ] 每轮均提供同 run ID 的四个原始事件时间戳，并计算 `wait→收集开始`、`收集开始→收集结束`、`收集结束→e2e 实际开始` 三段；值均非负，三段之和与总间隔差异不超过 4ms。
- [ ] 每轮基于 per-file `startedAtMs`/`endedAtMs` 列出三段内活动测试文件数；不得仅凭“最后一个已结束文件”的结束时间声称整段无测试运行。
- [ ] 完成记录逐轮列出 run ID、代码树 SHA、完成状态、四个原始时间戳、三段耗时、活动文件数及来源日志路径；不设置或暗含结果收集循环的最大时长门槛。

## DoD

真实落地标准是至少三轮完整 suite 的上述原始记录和计算结果被附入本任务完成记录，第三方可从列出的 suite 记录重算三段并复核区间活动文件数。若某段仍很长，按实测归因报告，不把“完成分析”偷换为“优化已完成”；任何性能优化应由证据另行决定。

## Touches

- tasks/gap-suite-e2e-gap-attribution.md