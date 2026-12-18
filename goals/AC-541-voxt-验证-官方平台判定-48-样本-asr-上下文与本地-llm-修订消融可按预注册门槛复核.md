---
id: AC-541
title: Voxt 验证：官方平台判定、48 样本 ASR 上下文与本地 LLM 修订消融可按预注册门槛复核
status: achieved
kind: criterion
goal: GOAL-068
criterion: node experiments/voxt-validation/check-goal.mjs --prereg
  experiments/voxt-validation/PREREG.md --report
  experiments/voxt-validation/REPORT.md
expect: exit 0，且 check-goal.mjs 逐条断言 GOAL-068 退出条件 1–7：(1)
  官方仓库/commit/license/模型与 Linux CPU 构建失败证据存在，报告明确区分原生 Voxt 与 portable 复现；(2)
  PREREG 早于任何新 revision 输出，48 样本 manifest 与 context pack 的 sha256 可从仓库外数据根复算；(3)
  Qwen3-ASR 1.7B/0.6B、MOSS-0.9B 的 no-context/project-index/oracle 与
  no-dict/project-index/oracle revision 配置均有逐样本 JSONL，字段含
  revision/promptVersion/arm/latency/peakRss 或 not-evaluated 原因；(4)
  REPORT/ADJUDICATION 含逐样本与聚合 CER/WER、标识符、最终文本质量、幻觉/意图保留、回声、p50/p90、RTF、CPU
  线程/RSS，并逐字声明无真正流式/不声称 post-stop 优化；(5) 预注册门槛未放宽，每配置给出 go/no-go 或
  not-evaluated；(6) 生产路径 server/、src/、shared/、package.json 零 diff，git
  未新增音频/权重，raw 数据/模型在仓库外；(7) 五个任务 done 且依赖边为 platform-audit → prereg → harness →
  cpu-run → scoring-report。
origin: GOAL-068；用户 2026-12-18 要求实际验证 Voxt 可移植机制并区分原生 Apple 实现。criterion 先以
  draft 占位，待 experiments/voxt-validation/check-goal.mjs 落地后激活。
activatedAt: 2026-12-18T05:08:10.914Z
statusLog:
  - at: 2026-12-18T05:08:10.914Z
    from: draft
    to: active
    actor: goal-driver
    reason: "triage: activate"
  - at: 2026-12-18T05:55:08.352Z
    from: active
    to: achieved
    actor: goal-cli
    reason: ""
fidelity:
  verdict: faithful
  reason: "fidelity judge: faithful"
  at: 2026-12-18T05:08:10.913Z
timeoutMs: 120000
---
