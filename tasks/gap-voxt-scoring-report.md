---
id: gap-voxt-scoring-report
title: Voxt 验证：统一评分、幻觉/意图保留、延迟与 go/no-go 报告
status: todo
labels:
  - gap
  - voxt
  - scoring
parent: null
children: []
extra:
  schema: plan
  acceptance: node --test experiments/voxt-validation/tests/score.test.mjs && test
    -s experiments/voxt-validation/REPORT.md && test -s
    experiments/voxt-validation/ADJUDICATION.md
depends_on:
  - gap-voxt-cpu-run
goal_ac: AC-541
---
## Proposal

把 36 个配置的逐样本输出统一打分并生成可复核报告：原始 CER/WER、标识符保真、最终文本质量、幻觉/意图保留、上下文回声、延迟（全量、batch post-stop、RTF、p50/p90、CPU 线程/RSS）、go/no-go 或 not-evaluated。报告必须明确 native Voxt 不可在 Linux CPU 运行，portable 复现不是原生 Voxt；无真正流式时间戳时不声称 post-stop 优化。

## Plan

1. `score.mjs` 读取 `REVISION.jsonl`、ASR 原始 JSONL、`references.json`、`PREREG.md`；对每个配置 × 样本计算：
   - 相对 relay verbatim 的 CER/WER、标识符逐字保真、有害错误/回声；
   - revision 相对 raw 的 CER 变化、内容保留率、意图 token F1、filler/self-correction 去除、数字/标识符凭空插入、否定/语言漂移；
   - 最终文本质量（内容保留 + intent F1 + 幻觉惩罚的复合读数；语义 judge 若同族/非独立标注）。
2. 聚合 p50/p90/p99、RTF、峰值 RSS、CPU 线程；区分 ASR 延迟、revision 延迟、batch post-stop 总延迟；无流式时间戳时只报 batch，不声称 post-stop 优化。
3. `report.mjs` 生成 `REPORT.md`：逐样本在前、聚合在后；native/portable 边界、oracle 不可部署、relay-as-reference 限制、not-evaluated 清单。
4. `adjudicate.mjs` 逐配置给 go/no-go/not-evaluated；门槛来自 PREREG，不放宽。
5. `check-goal.mjs`（AC-541 criterion）断言 48 样本、36 配置、JSONL 字段、PREREG 早于输出、门槛未改、报告/裁决词汇、五任务 done 与依赖、生产路径零 diff、无新增音频/权重、无外发。
6. 写测试：CER/WER、标识符、幻觉/内容保留、延迟聚合、缺失配置 not-evaluated、门槛不放宽；测试不读真实音频。
7. 最终 STATUS 报告列出 goal/task IDs、运行状态、证据路径与已知限制。

## AC

- [ ] `node --test experiments/voxt-validation/tests/score.test.mjs` exit 0，覆盖 CER/WER、标识符、幻觉/意图保留、延迟聚合、缺失配置、门槛。
- [ ] `node experiments/voxt-validation/score.mjs ...` exit 0，36 配置 × 48 样本全部有 evaluated 或 not-evaluated 原因；无 missing 静默通过。
- [ ] `REPORT.md` 含逐样本表、聚合、p50/p90、RTF、batch post-stop、CPU 线程/RSS、native/portable 边界与限制。
- [ ] `ADJUDICATION.md` 对每个配置给出 go/no-go/not-evaluated；oracle 标不可部署；project-index 是可部署近似。
- [ ] `node experiments/voxt-validation/check-goal.mjs ...` exit 0；生产路径零 diff；无新增音频/权重。
- [ ] 最终报告明确：原生 Voxt 在 Linux CPU 不可运行；portable 复现不是原生 Voxt；无真正流式时间戳，不声称 post-stop 优化。

## DoD

`REPORT.md`、`ADJUDICATION.md`、`scores.json`、`check-goal.mjs` 存在；36×48 逐样本可追溯；门槛未放宽；生产路径零改动；raw 数据/模型在仓库外；goal/task IDs 与证据路径可读。只写报告不跑真实输出不算完成。

## Touches

- tasks/gap-voxt-scoring-report.md
- experiments/voxt-validation/score.mjs (new)
- experiments/voxt-validation/report.mjs (new)
- experiments/voxt-validation/adjudicate.mjs (new)
- experiments/voxt-validation/check-goal.mjs (new)
- experiments/voxt-validation/tests/score.test.mjs (new)
- experiments/voxt-validation/REPORT.md (new)
- experiments/voxt-validation/ADJUDICATION.md (new)
