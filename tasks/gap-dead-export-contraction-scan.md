---
id: gap-dead-export-contraction-scan
title: P2 死导出/未引用模块收缩扫描：把 Knip/ts-prune 类读数做成只读周期探针，候选交人裁定，不自动删除
status: ready
labels:
  - gap
  - P2
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`contraction-candidates-signal-inventory-and-design`（done）覆盖恒绿闸、零读者状态文件、恒定读数、零引用文档、元机制体积，不覆盖代码死导出；`gap-archguard-duplication-and-file-size-ratchet`（ready）覆盖精确克隆，不是未引用导出；仓库没有 Knip/ts-prune/jscpd。无 open 任务认领本机制。

现状：收缩相目前只有 `scripts/contraction-candidates/scan.mjs` 的状态/文档/闸信号；代码侧没有「这个 export/模块还有没有读者」的读数。quay references 的收缩机制要求「候选可裁定、删除由人发起、扫描只读」，本条补的就是这个读数。

范围：只新增只读扫描器与基线，不删除任何代码；不改产品源码；不自动退役。

## Plan
1. 选择一个确定性、只读的扫描实现（Knip / ts-prune / 自写 AST 脚本），输出 `{file, export, kind, confidence, counterCheck}`；处理 barrel re-export、dynamic import、测试引用。
2. 三态：读不到 = `not-evaluated` + reason；读到 0 = 0；读到 N = N；绝不把缺失当 0。
3. 提交候选基线，只降不升；集成到 `scripts/contraction-candidates/scan.mjs` 的输出或并列 report。
4. 人类裁定四动词：退役 / 保留并注明理由 / 改为按需 / 误报；扫描器不删除、不写产品文件。
5. fixture 测试：有读者 export 不报、无读者 export 报、dynamic import 不误报、缺失输入 not-evaluated。

## AC
- [ ] AC1 **只读**：扫描运行前后 `git status --porcelain` 逐字节一致；`git diff --name-only` 不含产品源码；贴命令与读数。
- [ ] AC2 **确定性三态**：同一输入两次运行输出逐字节一致；缺失输入 = `not-evaluated` + reason；贴两次输出。
- [ ] AC3 **fixture 判别力**：有读者/无读者/dynamic import/缺失输入四个 fixture 的红/绿读数。
- [ ] AC4 **真实候选**：在 claudecodeui 上产出候选清单（至少列出 file/export/confidence/counterCheck），候选数 >0 或明确报告 0 的理由；不自动删除。
- [ ] AC5 **基线只降不升**：候选基线已提交；新增候选使判据红；贴 before/after。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-dead-export-contraction-scan --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 扫描命令与 JSON 摘要；(b) 四个 fixture 的红/绿读数；(c) 真实候选清单与 counterCheck；(d) 基线只降不升的正/负臂；(e) 只读证据（status/diff）；(f) anti-drift。若扫描器不可用，记录原因并保持 AC 未勾选，不得把「0 候选」当绿。

## Touches
- scripts/contraction-candidates/dead-exports.mjs (new)
- scripts/contraction-candidates/dead-exports.test.mjs (new)
- scripts/contraction-candidates/scan.mjs
- docs/proposals/contraction-candidates.md
- package.json
- tasks/gap-dead-export-contraction-scan.md