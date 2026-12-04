---
id: gap-routine-architecture-analysis-mcp-gateway-high-fanout
title: "architecture-analysis: 16 files with 240 outbound cross-package
  relations; the two registry files alone fan out 64 and 48 relations, and
  tools/read adds another 211."
status: ready
labels:
  - gap
  - routine-filed
  - architecture-analysis
parent: null
children: []
extra: {}
---
## Finding
16 files with 240 outbound cross-package relations; the two registry files alone fan out 64 and 48 relations, and tools/read adds another 211.

载体记录（逐字来源）：`.quay/routine-findings.jsonl` · routine `architecture-analysis` · probe `architecture-analysis` · runId `architecture-analysis-1796385186298` · ts `2026-12-04T11:53:06.298Z`。

该 finding 由例程的机械通道产出，本任务由**同一条通道**依赖 `plugin/scripts/routine-file-gate.ts` 的三道闸
（quality / dedup / rate）机械立案 —— ⛔ 不是由人转抄，也不是由探针自行执行。

- 观测符号：`registerMcpReadTools`、`registerMcpWriteTools`
- 涉及文件：
- `server/modules/mcp-gateway/mcp-read-tools-registry.ts:140`
- `server/modules/mcp-gateway/mcp-gateway.write-tools.ts:337`
- kind：`god-package`
- verdict：`confirmed`

## Requested action
Split the gateway registry into per-domain registrars that each import one domain service, keeping the gateway root on contracts only; AC: mcp-gateway package fanOut < 100.

## Effect Prediction
- metric: concept_recurs_after_merge
- expected: false
- statement: 修复后 `<none>` 不再以同一 subject 复发（同 concept_key 的后续记录数应为 0）
- recorded_at: 2026-12-04T11:53:06.298Z

## AC
- [x] `.quay/routine-findings.jsonl` 中 finding `mcp-gateway-high-fanout`（routine `architecture-analysis`，runId `architecture-analysis-1796385186298`）所描述的问题被复核并处置
- [x] 处置结论可核：要么修掉，要么写明「已有机制在管、失败在哪一步」，⛔ 不以「已注意到」结案

## DoD
- [x] 上面的判据实跑通过
- [x] ⛔ 探针只立案不执行：本任务若需要跑产出者/修复，由派发链执行，⛔ 不由例程代跑

## Touches
- `server/modules/mcp-gateway/mcp-read-tools-registry.ts`
- `server/modules/mcp-gateway/mcp-gateway.write-tools.ts`
- `tasks/gap-routine-architecture-analysis-mcp-gateway-high-fanout.md`

## 处置（Disposition）
结论：finding 复核为真（读数复现），但**不按 suggestedAction 机械拆包**；已有机制在管，机制失败在「人工裁定」这一步。

### 复核读数（worktree @ `8d2e47f9a`，archguard 0.1.45 fresh）
`node /data/home/yale/work/archguard/dist/cli/index.js analyze -s server/modules --lang typescript -f json --work-dir /tmp/archguard-mcp-gw-fanout --no-cache --concurrency 32`

`computePackageFanMetricsFromRelations(arch.json.relations, 目录包集合)`：
- `mcp-gateway`（根）fanOut=238 / fanIn=18；根层 16 个文件合计 238 条出边（finding 写「16 files with 240」）。
- `server/modules/mcp-gateway/mcp-read-tools-registry.ts` 出边 64（finding 64）；`mcp-gateway.write-tools.ts` 出边 51（finding 48）；`mcp-gateway/tools/read` 包 205（finding 211）。偏差是两次快照间的正常漂移，量级与归因一致 ⇒ 复核为 confirmed。
- 238 条出边拆解：**156 条**是根文件 → `mcp-gateway/tools/*` 子目录，仍是同一个 `mcp-gateway` 模块内部，只因包粒度是「目录」而被计成 cross-package；名义出模块的仅 82 条，其中还含 `import type` 解析到裸符号（如 `McpTargetKind`）的产物。

### 已有机制在管
- 这两个 registrar 文件不是意外：由 `11e4b3f47 refactor(server): break the mcp-gateway file-level import cycle`（任务 `gap-routine-architecture-analysis-cycle-mcp-gateway-intra-package-scc`）引入的 stage-2 **registrar 反转** —— 把 23 文件的文件级环集中到一个聚合点，并规定实现文件不得反向 import 它。聚合点是设计意图，两个文件头注释已写明。
- 真正的结构危害（环）由 AC-394 的 `server/shared/tests/server-import-cycle-budget.test.ts` 基线 + goal exit gate 守住；本 worktree 的 `archguard query --cycles`（server/modules scope）为 `[]`，环守卫为绿。

### 失败在哪一步（为什么不能按 suggestedAction 机械修）
- **suggestedAction 自身达不到它的 AC**：即使把两个 registry 文件完全移出根包，根包出边仍为 238−64−51 = **123 > 100**；剩余 123 来自 gateway runtime 文件（audit 25、transport 25、resolve-target 20、write-notification 16、project-create 13、resident-tools 10 等），suggestedAction 完全没触及它们。因此这不是一个可由「拆 registry」机械关闭的 gap。
- 把 registry 搬进 `tools/*` 子包只是把同一批边改记到子包（拆目录只把包内关系变跨包），**总耦合不变**；那是改指标，不是修问题。
- 真正的降法（gateway 根只依赖 contract，composition root 装配工具）是 `docs/proposals/mcp-gateway-tool-architecture.md` 的四层目标（R1–R5，stage 1+2）。该提案状态原文为「设计提案（2026-10-20），未实现；待评审/裁定」，**stage 0 = 人裁定**。机制卡在 stage 0（人工决定），不是 worker 可在本轮机械补齐的代码缺陷。

### 处置动作
- 不拆包（避免 metric gaming）；在两个 registrar 文件头以注释记录该裁定（comment-only，无行为变更），提交 `docs(mcp-gateway): record why the fanOut finding is the intentional registrar aggregation`。
- 后续若确要降 fanOut，按提案 stage 0→2 推进（人工裁定后另立实现任务，不在本 gap 任务代行）。

该轴仍暗,理由:shipped archguard-runner 只扫 quay 自身 scope，对本工作区六个 scope 全部返回 NOT EVALUATED、无法产出 L_G 目录环读数；本轮改用 archguard CLI 在 server/modules scope 单独取证（--cycles = []）

## 验证记录（Evidence）
- fanOut 读数：见 `## 处置` 的 analyze 命令与 `computePackageFanMetricsFromRelations` 输出（archguard 0.1.45，worktree @ `8d2e47f9a`）。
- 环读数：`archguard query --arch-dir /tmp/archguard-mcp-gw-fanout --scope 94b9c038 --cycles` → `[]`。
- 载体核对：`.quay/routine-findings.jsonl` 第 379 行 finding `mcp-gateway-high-fanout`（runId `architecture-analysis-1796385186298`，verdict `confirmed`）。
- 提交：本任务分支 `docs(mcp-gateway): record why the fanOut finding is the intentional registrar aggregation`。
