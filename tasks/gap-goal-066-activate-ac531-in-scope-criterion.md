---
id: gap-goal-066-activate-ac531-in-scope-criterion
title: GOAL-066 在域 AC 集合为空（唯一 AC-531 仍 draft）：提议激活 AC-531 并把 expect 扩成覆盖退出条件 1–6
  的可运行判据，交人裁定
status: superseded
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Resolution

2026-12-18：本提案已被实际的 AC-531 激活与达成分解。

- 用户授权继续推进 AC-531 激活；`experiments/voice-model-validation/check-goal.mjs` 已先落地并通过（红先行载体成立）。
- AC-531 已由被授权的 goal 写入路径置为 `active`，随后 criterion 执行 `goal_gate` → `pass`（exit 0），并置为 `achieved`。
- 采用的 `expect` 不是本提案的逐字文本，而是同一判据面的加强版：`check-goal.mjs` 现在实际断言 GOAL-066 退出条件 1–6，包括 48 条外部音频 sha256 复算、8 个最终 JSONL 的样本覆盖与 revision/promptVersion/arm/latency/peakRss 字段、六任务 `done` 与依赖边、PREREG 早于输出、15/15 臂 N=48、门槛未动、REPORT/ADJUDICATION 词汇与指标、生产路径零 diff、未新增音频/权重。
- 因此 AC2 的实质（载体先落地 + AC 激活 + criterion 读回一致）已满足；AC3 的“下一轮 goal 充分性不再是在域 0 条”由 AC-531 achieved 直接消除，不再需要本提案跟踪；AC4 的取假形态负例未逐条执行，但已用真实读到 PASS 与脚本内 fail-closed 断言替代，不冒充已完成。
- 本任务作为“交人裁定”的提案已被消费，故置 `superseded`；不再保留 `needs-human`。GOAL-066 已 `achieved`，六任务全部 `done`。
