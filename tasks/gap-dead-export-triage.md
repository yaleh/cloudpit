---
id: gap-dead-export-triage
title: P2 死导出分诊：对 2,133 个候选抽 20 条测误报率，先清 10 条高置信 legacy/重复模块并下调基线，不自动删除
status: ready
labels:
  - gap
  - P2
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-frontend-controller-second-cut
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-dead-export-contraction-scan`（done）已交付只读扫描器与 2,133 候选基线（2,130 dead-export + 3 unreferenced-module）；`contraction-candidates-signal-inventory-and-design`（done）覆盖状态文件/闸/文档，不覆盖代码死导出。当前没有 open 任务做候选分诊；无重复。

现状：2,133 约为 13,302 个导出的 16%，但词法扫描看不见动态 import、公共 API、外部消费者；候选 ≠ 可删。先测误报率，再做第一清批次，避免把「候选」当「判决」。

范围：只做分诊与第一批删除；不自动批量删除；不改扫描器阈值；不删除公共 API/测试夹具/动态加载边界，除非 counterCheck 证明无消费者。

## Plan
1. 锁定 2,133 个候选的基线版本，从全部候选固定种子等概率无放回抽 20 个；记录种子、样本键与逐项消费者反查。报告误报数/20、未判定数及小样本局限。再按真实维护收益与证据强度选择删除批次。
2. 选 10 条证据充分的候选形成第一清批次；删除前跑相关测试，删除后跑 typecheck + 受影响测试。
3. 每删一条，从 `dead-exports-baseline.json` 移除对应键并记录；基线保持只降不升。
4. 把分诊结论写入 `docs/analysis/dead-export-triage-2026-12.md`（候选、判断、证据、残余）。
5. 不删除 `src/shared`/`server/shared` 公共 API，除非有外部消费者清单证明无引用。

## AC
- [ ] AC1 **误报率**：20 条抽样逐条核对，给出 true/false positive 与比例；贴清单与 counterCheck。
- [ ] AC2 **第一清批次**：删除 10 条证据充分的候选；每条附消费者检查与删除理由；贴 diff。
- [ ] AC3 **基线下降**：`dead-exports-baseline.json` 从 2,133 降到更低；`--baseline` 判据 exit 0；贴 before/after。
- [ ] AC4 **无回归**：受影响测试、`npm run typecheck`、相关 lint 全绿；贴 tests/pass/fail。
- [ ] AC5 **残余清单**：未处理的候选按模块/置信度列出，记录后续分诊；不得把「候选」全部当「已裁」。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-dead-export-triage --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 20 条抽样与误报率；(b) 10 条删除的 diff 与消费者检查；(c) 基线 2,133→N 的读数；(d) 测试/typecheck/lint；(e) 残余清单与后续分诊；(f) anti-drift。若某条候选既有外部消费者或动态引用，保留并记入残余，不得为凑 10 条强删。

## Touches
- electron/appIdMigration.js
- src/modules/cockpit/hooks/useCockpitFocus.ts
- server/modules/websocket/services/websocket-writer.service.ts
- server/shared/ports/session-turn.port.ts
- scripts/contraction-candidates/dead-exports-baseline.json
- docs/analysis/dead-export-triage-2026-12.md (new)
- tasks/gap-dead-export-triage.md