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

- [ ] AC1 **duplicate detector 4 → 0**：对 server scope 运行 `archguard_detect_duplicates`；贴 baseline 4 组与改后 `totalGroups=0`（或等价 groups 为空），并列出被删除的四个本地实现。
- [ ] AC2 **共享接缝生效**：codebuddy、dsh、agy 的四个调用点改为导入 `server/modules/providers/shared` helper；provider 文件不再保留同名本地实现；贴 import 与删除行读数。
- [ ] AC3 **provider contract 全绿**：针对 provider 共享归一化和受影响 provider 的 contract 测试 exit 0；贴测试命令、tests/pass/fail 与 `npm run typecheck` exit 0。
- [ ] AC4 **无新增环**：`archguard_detect_cycles` server scope（package 与 file 粒度）→ `cycles=[]`、`maxScc=1`；与改前基线对比，不能新增 package/file 环。
- [ ] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-shared-normalization-seam --merge-target develop` → `ANTI-DRIFT OK`；无阈值修改。
- [ ] AC6 **失败路径**：若仍有重复组，记录剩余组、文件/行号与无法共享的原因；任务保持未完成，不得把 provider 特例解释为“可接受”或改 duplicate 阈值。

## DoD

真实落地：四个重复组消失，共享 helper 被 provider 实际导入并运行；贴出：

(a) archguard duplicate baseline 4 组与改后 0 组；
(b) 共享 helper 路径、导出符号与四个调用点；
(c) provider contract tests 与 typecheck 的 tests/pass/fail；
(d) cycle 检测的 `cycles=[]` / `maxScc=1`；
(e) anti-drift、diff 与阈值未改证据；
(f) 若未达 0 组，完整剩余项与原因。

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
- tasks/gap-provider-shared-normalization-seam.md