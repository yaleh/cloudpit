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
- [x] AC1 **误报率**：20 条抽样逐条核对，给出 true/false positive 与比例；贴清单与 counterCheck。
- [x] AC2 **第一清批次**：删除 10 条证据充分的候选；每条附消费者检查与删除理由；贴 diff。
- [x] AC3 **基线下降**：`dead-exports-baseline.json` 从 2,133 降到更低；`--baseline` 判据 exit 0；贴 before/after。
- [x] AC4 **无回归**：受影响测试、`npm run typecheck`、相关 lint 全绿；贴 tests/pass/fail。
- [x] AC5 **残余清单**：未处理的候选按模块/置信度列出，记录后续分诊；不得把「候选」全部当「已裁」。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-dead-export-triage --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 20 条抽样与误报率；(b) 10 条删除的 diff 与消费者检查；(c) 基线 2,133→N 的读数；(d) 测试/typecheck/lint；(e) 残余清单与后续分诊；(f) anti-drift。若某条候选既有外部消费者或动态引用，保留并记入残余，不得为凑 10 条强删。

## Touches
- electron/appIdMigration.js
- src/modules/cockpit/hooks/useCockpitFocus.ts
- server/modules/websocket/services/websocket-writer.service.ts
- server/modules/websocket/README.md
- server/modules/llm-gateway/llm-protocols.ts
- server/cockpit-fleet-wiring.ts
- server/modules/voice/voice-data.ts
- server/modules/providers/services/sessions/sessions-watcher.service.ts
- src/modules/command-palette/hooks/useSessionMessageSearch.ts
- server/modules/architecture/service.ts
- server/modules/database/schema.ts
- scripts/voice-phase0-report.mjs
- server/modules/providers/list/codex/host/index.ts
- server/modules/quay/service/index.ts
- server/shared/ports/session-turn.port.ts
- scripts/contraction-candidates/dead-exports-baseline.json
- docs/analysis/dead-export-triage-2026-12.md (new)
- tasks/gap-dead-export-triage.md

## Evidence

实现与全部读数见 `docs/analysis/dead-export-triage-2026-12.md`（§1–§7）。要点：

- **AC1 误报率**：锁定 `adcb9170b:scripts/contraction-candidates/dead-exports-baseline.json` 的 2,133 条；样本算法 = 对第 i 条计算 `sha256(SEED:i:kind:target)` 升序取前 20，`SEED=gap-dead-export-triage-2026-12`（可复现、等概率无放回）。20 条逐条 counterCheck（grep 定义文件外提及 + 测试读者/动态 import/barrel/公共面）：**误报 0/20 = 0%**，未判定 0/20；0/20 的 95% 上界 ≈ 16.8%（rule of three）。形态：死 barrel re-export 9/20、内部自用型 export 11/20。清单见 docs §2。
- **AC2 第一清批次**：主批次 10 条删除项（15 个候选条目）：`electron/appIdMigration.js` 8 条死导出、删 `src/modules/cockpit/hooks/useCockpitFocus.ts`（旧路径重复，5 条目）、删 `server/modules/websocket/services/websocket-writer.service.ts`（旧 writer，2 条目）；每条消费者检查见 docs §2b/§3。补充批次 10 条（10 条目）全部来自固定种子样本：内部自用型 export 8 条 + 源导出另有直接读者的死 barrel re-export 2 条；见 docs §3b。合计 20 条删除项 / 25 个候选条目；重扫 `removed=25, added=0`。`server/shared/ports/session-turn.port.ts` 按 Plan 5 保留（4 条目记入残余）。
- **AC3 基线下降**：`--emit-baseline` 刷新后条目 **2,133 → 2,132**；`--baseline` → `{"status":"ok","baselineCandidates":2132,"newCandidates":[]}`，**exit 0**（merge develop 后复跑同读数）。披露：同一棵 develop 树开工时实时读数是 2,157（44 个 current-only 键、20 个 stale 键，来自兄弟任务并发落地与 CodeBuddy settings 搬路径）；归因 **2,133 − 25（本任务）− 20（stale 键）+ 44（新键）= 2,132**；同树读数 2,157 → 2,132。
- **AC4 无回归**：electron appid 16/16；websocket 模块 168/168；dead-exports 判据 4/4；补充批次受影响 server 测试（llm-client / voice-data / sessions-watcher ×2 / migrations / codex-host multihost / goal-exit-gate）40/40；`npm run typecheck` 绿（root+server+scripts）；改动面 `npx oxlint` exit 0。全量 lint 为 develop 既有 baseline-red（23 错误：`src/modules/chat-session/hooks/sessionStore.ts` 21、`server/modules/settings/tests/codebuddy-models-json.test.ts` 2），均未触碰。
- **AC5 残余清单**：2,132 条 = dead-export 2,131 + unreferenced-module 1（session-turn.port）；confidence high 1,154 / medium 978；barrel `index.ts` 死 re-export 651（648 medium）；top 模块 providers 430 / quay 245 / observation 101 / architecture 79；策略保留 session-turn port 4 条与 `src/shared`/`shared` 面候选。详见 docs §6。
- **AC6 anti-drift**：`anti-drift-touches-check.js --task gap-dead-export-triage --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-dead-export-triage — 17 actual file(s), all within declared Touches (18 glob(s))`，exit 0（merge develop 后结论不变）。实际变更面 17 文件：2 个删除、1 个新 docs、1 个基线、1 个 README、12 个源码（electron + 11 个样本/legacy 文件）。
- **ADR-007 暗轴**：该轴仍暗,理由:本任务只删除无入边模块与无读者导出，不新增/不重构架构依赖，未产出 archguard L_D/L_G 读数。

## Touches note

补充批次的 11 个文件经 `task_write` 在本节声明（README 随 websocket writer 删除同步、10 个样本内低风险死导出/死 re-export），均为本任务证据链的一部分。
