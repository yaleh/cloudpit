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
- [x] AC1 **只读**：扫描运行前后 `git status --porcelain` 逐字节一致；`git diff --name-only` 不含产品源码；贴命令与读数。
- [x] AC2 **确定性三态**：同一输入两次运行输出逐字节一致；缺失输入 = `not-evaluated` + reason；贴两次输出。
- [x] AC3 **fixture 判别力**：有读者/无读者/dynamic import/缺失输入四个 fixture 的红/绿读数。
- [x] AC4 **真实候选**：在 claudecodeui 上产出候选清单（至少列出 file/export/confidence/counterCheck），候选数 >0 或明确报告 0 的理由；不自动删除。
- [x] AC5 **基线只降不升**：候选基线已提交；新增候选使判据红；贴 before/after。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-dead-export-contraction-scan --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) 扫描命令与 JSON 摘要；(b) 四个 fixture 的红/绿读数；(c) 真实候选清单与 counterCheck；(d) 基线只降不升的正/负臂；(e) 只读证据（status/diff）；(f) anti-drift。若扫描器不可用，记录原因并保持 AC 未勾选，不得把「0 候选」当绿。

## Touches
- scripts/contraction-candidates/dead-exports.mjs (new)
- scripts/contraction-candidates/dead-exports.test.mjs (new)
- scripts/contraction-candidates/dead-exports-baseline.json (new)
- scripts/contraction-candidates/scan.mjs
- docs/proposals/contraction-candidates.md
- package.json
- tasks/gap-dead-export-contraction-scan.md

## Evidence

实现（只读、无删除）：`dead-exports.mjs`（行首 export 声明 + 相对/`@`/`@shared` import 解析，`./x.js`→`x.ts`；barrel/star/namespace/dynamic import 保守判活；三态；`--baseline`/`--emit-baseline`）、`dead-exports.test.mjs`（4 用例）、`scan.mjs --with-dead-exports` 并列输出、`dead-exports-baseline.json`（合并 develop 后 2133 键）、`docs/proposals/contraction-candidates.md` §2/§3.1/§4/§8.1。

- AC1 只读（worktree，已提交实现后）：扫描前 `git status --porcelain` 0 字节，扫描后 0 字节（`cmp` 一致）；`git diff --name-only` 为空。产品源码（src/server/shared）零改动——交付面只有 scripts/ 与 docs/。
- AC2 确定性三态：两次 `node dead-exports.mjs --root .` 输出 sha256 均为 `f0b6271378febf7d852f6fe50c23a9d9ed9a0da15ae522fc0eb7204d26e442d3`（逐字节一致，输出不含墙钟时间；该读数在合并 develop 前的树取得，合并后同一输入仍逐字节稳定）。缺失输入 `/tmp/de-missing-in` → `evaluated:false`、`reason:"no source files (.ts, .tsx, .js, .jsx, .mjs, .cjs) found under /tmp/de-missing-in"`、exit 0（不是 0 候选 = 绿）。
- AC3 fixture 判别力（`node --test --test-reporter=spec scripts/contraction-candidates/dead-exports.test.mjs`，4 pass / 0 fail）：
  - 有读者：`export:src/has-reader.ts#usedByReader` 被 `consumer.ts` 导入 → GREEN（不报）；
  - 无读者：`export:src/no-reader.ts#orphaned` → RED（`dead-export`，带 confidence/counterCheck/evidence）；
  - dynamic import：`export:src/dynamic-target.ts#dynamicallyUsed` 经 `await import('./dynamic-target.js')` → GREEN（且 `module:src/dynamic-target.ts` 不报未引用）；
  - 缺失输入：空根 → `evaluated:false` + reason。
- AC4 真实候选（claudecodeui，合并 develop 后当前树；3133 源文件 / 13302 导出）：2133 候选 = `dead-export` 2130 + `unreferenced-module` 3。样例：
  - `file=electron/appIdMigration.js export=createMacKeychainAdapter kind=dead-export confidence=high counterCheck="A lexical scan cannot see every consumer…"`;
  - `file=electron/appIdMigration.js export=LEGACY_PRODUCT_NAME kind=dead-export confidence=high`;
  - `module=src/modules/cockpit/hooks/useCockpitFocus.ts kind=unreferenced-module confidence=medium`（与 workspace/hooks 同名 hook 并存，全仓无指向旧路径的导入）；另两条 `server/modules/websocket/services/websocket-writer.service.ts`、`server/shared/ports/session-turn.port.ts`。
  扫描器不删除、不写产品文件。
- AC5 基线只降不升：`dead-exports-baseline.json` 已提交（合并 develop 后 2133 个 kind+target 键；合并前 2127，新增 6 条来自 develop 上兄弟任务，已随合并刷新）。before：`--baseline` 当前集 → exit 0，`{"status":"ok","baselineCandidates":2133,"newCandidates":[]}`。负臂（夹具，after）：新增 `src/new-dead.ts` 后 `--baseline` → exit 1，`status:"new-candidates"`，`newCandidates` 含 `export:src/new-dead.ts#newlyDead`。只减 arm：基线是当前集的超集 → exit 0。fail-closed arm：缺失输入 + `--baseline` → exit 3 `status:"not-evaluated"`。
- AC6 anti-drift：`node --no-warnings /data/home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-dead-export-contraction-scan --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-dead-export-contraction-scan — 5 actual file(s), all within declared Touches (7 glob(s))`（exit 0）。变更面：dead-exports.mjs / dead-exports.test.mjs / dead-exports-baseline.json / scan.mjs / docs/proposals/contraction-candidates.md。
- 集成：`scan.mjs --root . --with-dead-exports --max-per-kind 3` → summary 追加 `dead-export` 3 / `unreferenced-module` 3，`skipped` 记 `reported 6/2127 candidate(s) (capped at 3/kind)`。

该轴仍暗,理由:本任务仅新增只读收缩扫描器与候选基线，不改变模块/依赖图，无 L_D/L_G 读数可产出