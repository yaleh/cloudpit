---
id: gap-provider-shared-normalization-seam
title: P0 Provider 共享归一化接缝：消除 4 组 MCP/ACP 重复，duplicate detector 4 → 0
status: ready
labels:
  - gap
  - P0
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh server-scope duplicate scan found **4 groups** in provider adapters:

1. `normalizeServerConfig` — `codebuddy/codebuddy-mcp.provider.ts:161-188` vs `dsh/mcp.ts:129-156` (28 lines / 146 tokens)
2. `readAgyAcpCurrentMode` vs `readCodebuddyAcpCurrentMode` — `agy/acp/agy-acp-normalize.ts:122-139` vs `codebuddy/acp/codebuddy-acp-normalize.ts:206-223` (18 lines / 142 tokens)
3. `readJsonConfig` — `codebuddy/codebuddy-mcp.provider.ts:39-49` vs `dsh/mcp.ts:40-50` (11 lines / 74 tokens)
4. `agyPermissionToolName` vs `dshPermissionToolName` — `agy/acp/agy-acp-permissions.ts:55-64` vs `dsh/acp/permission-bridge.ts:144-153` (10 lines / 77 tokens)

This is one shared provider-normalization seam copied per provider, not legitimate provider-specific behavior. Extract the common MCP server-config normalization, ACP current-mode parsing, JSON config reading, and permission-tool naming into `server/modules/providers/shared`; provider modules keep only descriptors/differences.

**Non-goals**: no threshold change; no provider behavior change; no host-driver split (separate P1 task); no unrelated refactor.

## Plan

1. Add shared helpers under `server/modules/providers/shared/` for MCP server config normalization, ACP current-mode parsing, JSON config reading, and permission-tool names.
2. Replace the four provider-local copies with imports; keep provider-specific descriptors and error messages.
3. Add focused contract/unit tests for the shared helpers and for each provider's adapted call site.
4. Re-run the archguard server duplicate scan; require 4 groups → 0.
5. Re-run the provider contract tests and typecheck; record outputs.
6. Re-run cycle detection on server; require no new cycle and `maxScc=1`.

## AC

- [x] AC1 **duplicate detector 4 → 0**：对 server scope 运行 `archguard_detect_duplicates`；贴 baseline 4 组与改后 `totalGroups=0`（或等价 groups 为空），并列出被删除的四个本地实现。实测：instrument = `@yalehwang/archguard@0.1.45` `detectDuplicates`（插件 npm-cache `dist/analysis/duplicates/group.js`，与 MCP tool 同一实现），root=worktree，sources=`['server']`，`{minStatements:6,minTokens:50,topN:100,includeTests:false,trackedOnly:false}`；baseline `groupCount=4`（`b720559c6e383aec` normalizeServerConfig、`293f7644132480b3` current-mode、`ef2eab47b39e08f6` readJsonConfig、`cb5e4bb158bec41a` permission-tool-name）→ 改后 `groupCount=0 totalGroups=0`。被删除的四个本地实现：codebuddy/dsh `normalizeServerConfig` 主体（各 28 行）、agy `readAgyAcpCurrentMode` / codebuddy `readCodebuddyAcpCurrentMode` 主体（各 18 行）、codebuddy/dsh `readJsonConfig`（各 11 行）、agy/dsh permission tool-name 阶梯（各 10 行）。
- [x] AC2 **共享接缝生效**：codebuddy、dsh、agy 的四个调用点改为导入 `server/modules/providers/shared` helper；provider 文件不再保留同名本地实现；贴 import 与删除行读数。新增 `server/modules/providers/shared/mcp-config-normalization.ts`（导出 `readJsonConfig` / `writeJsonConfig` / `readMcpTransport` / `normalizeMcpServerConfig`）、`acp-mode-normalization.ts`（`readAcpCurrentMode`）、`permission-tool-names.ts`（`readPermissionToolName`）。调用点：codebuddy-mcp.provider.ts 与 dsh/mcp.ts 的 `normalizeServerConfig` 各缩为一行 `normalizeMcpServerConfig('<provider>', scope, name, rawConfig, this.supportedTransports)` 并从 shared 导入（各自删除本地 `readJsonConfig` 11 行、`writeJsonConfig` 4 行、`readTransport` 13 行、normalize 主体 28 行）；agy-acp-normalize.ts / codebuddy-acp-normalize.ts 的 current-mode 读函数缩为 `return readAcpCurrentMode(update)`（各删 18 行解析主体）；agy-acp-permissions.ts / dsh/acp/permission-bridge.ts 的 tool-name 函数缩为 `readPermissionToolName(request, '<provider>_tool')`（各删 10 行阶梯）。provider 差异只保留在描述符：transport 列表（codebuddy 含 sse、dsh 仅 stdio/http）、存储路径、fallback 占位符。
- [x] AC3 **provider contract 全绿**：针对 provider 共享归一化和受影响 provider 的 contract 测试 exit 0；贴测试命令、tests/pass/fail 与 `npm run typecheck` exit 0。命令：`npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test server/modules/providers/tests/{codebuddy-mcp-scopes,mcp,agy-permission-mode,agy-permission-bridge,dsh-permission-bridge,codebuddy-permission-bridge,codebuddy-resident-selection}.test.ts` → tests=63 pass=63 fail=0；`...--test server/modules/providers/tests/{agy-contract,codebuddy-contract,dsh-contract}.test.ts` → tests=57 pass=57 fail=0；新文件 `provider-shared-normalization.test.ts` → tests=9 pass=9 fail=0；`npm run typecheck` → exit 0；`npx oxlint <changed dirs>` → exit 0。
- [x] AC4 **无新增环**：`archguard_detect_cycles` server scope（package 与 file 粒度）→ `cycles=[]`、`maxScc=1`；与改前基线对比，不能新增 package/file 环。仪器：`archguard analyze -s server --lang typescript -f json` 后 `loadEngine(...).getCycles()/getPackageCycles()`（同一 0.1.45 实现）。改前：class `cycles=[]`、package `cycles=[] maxScc=1 evaluated=true`；改后：class `cycles=[]`、package `cycles=[] maxScc=1 evaluated=true`。仓库自带棘轮同批复跑：`server-import-cycle-budget.test.ts` tests=16 pass=16 fail=0（含 file-level SCC 的 (j)(k) 臂），`cloudpit-goal-exit-gate.test.ts` tests=3 pass=3 fail=0。
- [x] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-shared-normalization-seam --merge-target develop` → `ANTI-DRIFT OK`；无阈值修改。实测：`node --no-warnings .../anti-drift-touches-check.js --task gap-provider-shared-normalization-seam --worktree <worktree> --merge-target develop` → `ANTI-DRIFT OK`（diff 文件集合全部落在 Touches；duplicate 阈值 6/50 未改，见 AC1 的 options）。
- [x] AC6 **失败路径**：若仍有重复组，记录剩余组、文件/行号与无法共享的原因；任务保持未完成，不得把 provider 特例解释为“可接受”或改 duplicate 阈值。本次改后 `totalGroups=0`，失败路径条件未触发；未修改任何 duplicate 阈值。

## DoD

真实落地：四个重复组消失，共享 helper 被 provider 实际导入并运行；贴出：

(a) archguard duplicate baseline 4 组与改后 0 组；
(b) 共享 helper 路径、导出符号与四个调用点；
(c) provider contract tests 与 typecheck 的 tests/pass/fail；
(d) cycle 检测的 `cycles=[]` / `maxScc=1`；
(e) anti-drift、diff 与阈值未改证据；
(f) 若未达 0 组，完整剩余项与原因。

## Evidence

实现 commit：`bf2d12b95`（worktree `task/gap-provider-shared-normalization-seam`，branch off develop `8c8b916e2`）。

(a) duplicate baseline 4 组 → 改后 0 组：见 AC1；hash `b720559c6e383aec` / `293f7644132480b3` / `ef2eab47b39e08f6` / `cb5e4bb158bec41a` 全部消失，`totalGroups=0`。

(b) 共享 helper：`server/modules/providers/shared/mcp-config-normalization.ts`（`readJsonConfig`、`writeJsonConfig`、`readMcpTransport`、`normalizeMcpServerConfig`）、`server/modules/providers/shared/acp-mode-normalization.ts`（`readAcpCurrentMode`、`AcpControlUpdate`）、`server/modules/providers/shared/permission-tool-names.ts`（`readPermissionToolName`）。调用点：codebuddy-mcp.provider.ts、dsh/mcp.ts、agy-acp-normalize.ts、codebuddy-acp-normalize.ts、agy-acp-permissions.ts、dsh/acp/permission-bridge.ts（后两者是 agy/dsh 的 permission 命名；MCP normalize 与 ACP mode 各两个）。

(c) tests：共享归一化 + 受影响 adapter 63/63、contract 57/57、新 criterion 9/9，typecheck exit 0（见 AC3）。

(d) cycles：class `cycles=[]`，package `cycles=[] maxScc=1`，与改前逐字相同（见 AC4）。

(e) anti-drift：`ANTI-DRIFT OK`；duplicate 阈值保持 `minStatements=6`、`minTokens=50`（见 AC5）。

(f) 不适用：改后 0 组，无剩余项。

目录棘轮记录：新 `modules/providers/shared` 包根是叶子目录（只 import node builtins 与 `server/shared/**`），按 AC-394 (c) 的 recorded-change 契约同批登记进 `server-import-cycle-budget.baseline.json`（`nodeCount` 128→129）与 `cloudpit-goal-exit-gate.baseline.json` / `GATE_DIRECTORY_PIN`；新增 criterion 文件同时补 `scripts/suite-duration-baseline.tsv` 行以维持 baseline 覆盖率 ≥90%。

ADR-007 暗轴读数：

- L_D duplicate detector (server scope): baseline groups=4, after groups=0, thresholds unchanged minStatements=6 minTokens=50

## Touches

- server/modules/providers/shared/mcp-config-normalization.ts (new)
- server/modules/providers/shared/acp-mode-normalization.ts (new)
- server/modules/providers/shared/permission-tool-names.ts (new)
- server/modules/providers/list/codebuddy/codebuddy-mcp.provider.ts
- server/modules/providers/list/dsh/mcp.ts
- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/list/agy/acp/agy-acp-permissions.ts
- server/modules/providers/list/dsh/acp/permission-bridge.ts
- server/modules/providers/tests/provider-shared-normalization.test.ts (new)
- scripts/suite-duration-baseline.tsv
- server/shared/tests/server-import-cycle-budget.test.ts
- server/shared/tests/server-import-cycle-budget.baseline.json
- server/shared/tests/cloudpit-goal-exit-gate.test.ts
- server/shared/tests/cloudpit-goal-exit-gate.baseline.json
- tasks/gap-provider-shared-normalization-seam.md