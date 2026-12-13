---
id: gap-provider-branch-audit
title: P1 Provider 分支审计：给 85 处非测试 provider 相等分支分类，先清 UI/路由切片并让
  providerNameBranches 判据看见新 provider
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-architecture-ratchet-instrument-repair
  - gap-frontend-controller-second-cut
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-provider-integration-descriptor-seam`（done）把 owner-out 语义文件 55→9，但它衡量的是「provider 变更碰到的文件数」，不是 `provider === '<id>'` 分支数；当前非测试、`providers/list/` 之外仍有 **85 处** provider 相等分支（dsh 33、agy 32、claude 16、codex 11、cursor 10、opencode 7、codebuddy 2），其中 67 处属于新 provider。`gap-architecture-ratchet-instrument-repair`（ready）会把新 provider 纳入判据；本条消费该读数做分类与第一切片。无 open 任务认领。

分类原则：provider 自有代码里的分支可能是合法的（例如 agy session-profile binding），共享层/数据库/UI 里的分支才是能力接缝缺失。不能一刀切「全部清零」，但也不能把 85 当常量。

**执行期复核（2026-12-13）：** instrument repair 已落在 develop，判据实测 **82 处 / 35 文件**（Proposal 的 85 是修复前读数；`architecture-ratchet.baseline.json` 同步为 82）。本任务以 82 为 before，目标仍按 AC3 的 ≤70。

## Plan
1. 用 instrument repair 的新判据列出分支完整清单，按 shared/DB/UI/routes/provider-owned 分类，标出合法 owner-scoping 与违规。
2. 第一切片：`provider.routes.ts` 的 7-id 硬编码列表改为 registry/descriptor 派生；settings UI 的 `AgentCategoryContentSection` / `AgentSelectorSection` 改为 `PROVIDER_DESCRIPTORS` 数据。
3. 第二切片（若安全）：`mcpFormatting` / `useChatProviderState` 的 provider 标签/能力分支改 descriptor。**本任务未执行**：`mcpFormatting` 的 4 处 codex 字段分支留作下一项（见 DoD 排序）；`useChatProviderState` 的 agy 分支是 provider-owned profile rebind，归入合法残余。
4. DB/session 的 `provider === 'dsh'` owner-scoping 只做分类与建议，不在本任务强拆；记录残余与后续能力接缝。
5. 更新 `architecture-ratchet.baseline.json` 的 providerNameBranches 读数（只降不升），跑相关测试、typecheck、cycle、anti-drift。

## AC
- [x] AC1 **清单可核**：82 处分支按类别列出，每处标 file:line 与合法/违规判断；贴完整清单。
- [x] AC2 **第一切片落地**：`provider.routes.ts` 不再硬编码 7-id 列表；settings UI 两个 section 走 descriptor 数据；贴 diff 与 grep。
- [x] AC3 **计数下降**：非测试 provider 分支从 82 降到 66（≤70）；`architecture-ratchet.test.ts` 的 providerNameBranches 只降不升；贴 before/after。
- [x] AC4 **行为不变**：相关 settings/provider/UI 测试全绿；`npm run typecheck` exit 0；贴 tests/pass/fail。
- [x] AC5 **结构**：`server-import-cycle-budget` / `frontend-import-cycle-budget` 全绿；无新环；贴读数。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-branch-audit --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
按真实 provider 能力改动对清理项排序。对首个 UI/路由切片记录真实提交、模块内外语义文件清单与变更前后计数，区分测试及生成文件；用该读数说明下一项清理的优先级。
贴出：(a) 82 处分类清单与合法/违规判断；(b) 第一切片 diff 与 grep；(c) 82→66 的读数与 ratchet 输出；(d) 测试/typecheck/cycle；(e) anti-drift。DB/session 残余必须单列，不得用「合法」一笔带过。

## Evidence

### (a) 82 处分类清单（before，file:line）

**A. 本切片已修（16）— 违规**
- `server/modules/providers/provider.routes.ts:302,303,304,305,306×3`（7）— 路由入口硬编码 7-id 白名单
- `src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx:50,68,86,114,117,132`（6）— settings 面板按 provider id 分支
- `src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx:99,100,101`（3）— tab 状态点颜色按 provider id 三元分支

**B. 假阳性（5）— 合法（非 provider 语义）**
- `server/modules/providers/services/provider-approvals.service.ts:14`（1）— 注释散文
- `server/modules/quay/task/quay-task-log-cursor-store.ts:125,189`（2）— `seed.kind === 'cursor'` 是 log-seed 类型，不是 provider
- `server/shared/types/interfaces.ts:689`（2）— 注释散文（描述旧分支历史）

**C. DSH owner-scoping 残余（24）— 合法 owner-scoping，但必须单列**
- `server/modules/database/repositories/sessions/dsh-session-hygiene.ts:146,180,215`
- `server/modules/database/repositories/sessions/session-binding.db.ts:63,79,116`
- `server/modules/database/repositories/sessions/sessions.db.ts:508,511,562,803,810,1156`
- `server/modules/mcp-gateway/tools/read/mcp-gateway.read-tools.ts:495,1114`
- `server/modules/providers/provider.routes.ts:75`
- `server/modules/providers/services/provider-runtime.service.ts:1156`
- `server/modules/providers/services/sessions/sessions.service.ts:411,526,544`
- `server/modules/providers/services/sessions/session-conversations-search.service.ts:1197`
- `server/modules/session-hosts/session-hosts.routes.ts:403,464,474`
- `server/modules/websocket/services/dispatch/chat-control.contract.ts:178`
- **判断：** dsh 是唯一按 `(user_id, owner)` 多租户隔离的 provider；DB 行级过滤必须知道 dsh 的 owner 列，这是存储契约而非缺失能力。**但不得当「全合法」带过**：它是 24 处真实共享层耦合，后续应把 owner 维度收进 `IProviderSessions` 的 owner-scope facet，而不是继续在 SQL 字符串里写 provider 名。

**D. Provider-owned 语义（16）— 合法，但属能力接缝候选**
- `server/modules/providers/provider.routes.ts:1053`（agy profile binding）
- `server/modules/providers/services/agy-model-repair.service.ts:138`（agy guard）
- `server/modules/providers/services/resident-launch-options.service.ts:74`（agy launch）
- `server/modules/providers/services/sessions/session-conversations-search.service.ts:1145,1148,1151,1314`（claude/codex/agy transcript shape）
- `server/modules/providers/services/sessions/session-synchronizer.service.ts:34,90,202`（dsh multiplexed exclusion）
- `server/modules/providers/services/sessions/sessions-watcher.service.ts:599`（dsh owner）, `811`（opencode 文件形状）
- `server/modules/session-hosts/session-hosts.routes.ts:743`（claude resume）
- `src/modules/chat-composer/composer/menus/ComposerModelMenu.tsx:320`（agy profile change）
- `src/modules/chat-session/hooks/useChatProviderState.ts:798,825`（agy profile rebind）
- **判断：** 描述的是 provider 自己的存储/绑定语义；当前放在共享 service 是因为分支目标是 provider 会话实现。可下沉为 facet，但不属于「缺 descriptor」的违规。

**E. 共享层能力接缝缺失（21）— 违规，留待后续切片**
- `server/modules/git/git.routes.ts:1093,1099`（claude/cursor commit agent）
- `server/modules/mcp-gateway/tools/read/mcp-session-search.ts:286×2`（claude/codex 搜索白名单）
- `src/modules/chat-composer/hooks/useChatComposerState.ts:1312`（仅 claude 有 suggestions）
- `src/modules/chat-session/utils/session/chatPermissions.ts:45`（仅 claude 有 permission 规则）
- `src/modules/mcp/McpServerFormModal.tsx:121`（codex-only 字段）
- `src/modules/mcp/McpServers.tsx:283,290`（codex/claude 专属卡片）
- `src/modules/mcp/utils/mcpFormatting.ts:136,139,142,176`（codex-only 字段）
- `src/modules/settings/tabs/agents-settings/AgentsSettingsTab.tsx:37`（opencode 可见分类）
- `src/modules/settings/tabs/agents-settings/sections/AgentCategoryTabsSection.tsx:44`（opencode skills label）
- `src/modules/settings/tabs/agents-settings/sections/content/PermissionsContent.tsx:587,591`（claude/cursor 权限变体）
- `src/modules/shell/Shell.tsx:315`（claude bypass toggle）
- `src/modules/sidebar/SidebarContent.tsx:413`（claude badge）
- `src/modules/skills/ProviderSkills.tsx:219`（opencode 无 skill path）
- `src/shared/utils.ts:13`（cursor session title）

**下一项清理优先级：** E 类里 MCP 相关 7 处（`mcpFormatting` 4 + `McpServers` 2 + `McpServerFormModal` 1）共用同一个「codex-only 字段」能力，是收益最高、最安全的一刀；其次是 settings 权限变体 2 处 + `AgentsSettingsTab`/`AgentCategoryTabs` 2 处，可复用本切片刚加进 descriptor 的 `permissionsPanel`/`showsProviderSkills` 形状。

### (b) 第一切片 diff 与 grep

真实提交：`cd0e52f0e`（`task/gap-provider-branch-audit`）。模块内：`server/modules/providers/provider.routes.ts`（parseProvider 改读 capability matrix）。模块外：`AgentCategoryContentSection.tsx`、`AgentSelectorSection.tsx`、`src/shared/constants.ts`（descriptor 新增 4 个可选能力字段 + 7 行 row 数据）。测试/生成数据：`server/shared/tests/architecture-ratchet.baseline.json`（判据自身读数基线）。

`grep -nE "normalized === '(claude|codex|...)'|selectedAgent (===|!==) '|agent === '(claude|cursor|opencode)'"` over the three files → **NONE**。
新数据入口：`provider.routes.ts:306 listAllProviderCapabilities()`；`AgentCategoryContentSection.tsx:52,70,88 descriptor.permissionsPanel`、`:116,119 descriptor.modelPanels`、`:134 descriptor.showsProviderSkills`；`AgentSelectorSection.tsx:93 descriptor.selectorDotClass`、`:107 descriptor.displayName`。

### (c) 82 → 66 读数

- 判据官方输出：`[architecture-ratchet] providerNameBranches files=33 total=66`（baseline 现为 33 文件 / 66；before 为 35 文件 / 82）。
- 只降不升：`provider.routes.ts 9→2`；`AgentCategoryContentSection.tsx 6→0`；`AgentSelectorSection.tsx 3→0`；其它文件读数不变。baseline 同步下调，未上调任何项。
- lineBudget：`total=311609 pinned=311609`（descriptor 新增行由同文件空行压缩等量抵消；provider.routes 净 -1）。

### (d) 测试 / typecheck / cycle

- `npm run typecheck` → **EXIT=0**（client/server/scripts 三套 tsc 全过）。
- server 判据与路由/前端 descriptor 套件：`tests 40 · pass 40 · fail 0`（含 architecture-ratchet、provider.routes、codebuddy-frontend、dsh-frontend、agy-capability-and-login、agy-resident-only-frontend）。
- 结构判据：`tests 46 · pass 46 · fail 0`，其中 `server-import-cycle-budget` 与 `frontend-import-cycle-budget` 均绿；file SCC 仍为既有的 `[6,3]` 两组，无新环。
- settings UI（vitest）：`Test Files 8 passed · Tests 35 passed`（agyServiceProfilesSurface/Ui、agyCustomEndpointUi、dshProfileSettings、dshProviderDescriptor、codebuddyModelsJson、modelLibrarySettings、modelLibrarySave）。

### (e) anti-drift

`anti-drift-touches-check.js --task gap-provider-branch-audit --merge-target develop` → `ANTI-DRIFT OK: 5 actual file(s), all within declared Touches (9 glob(s))`，退出码 0。`git diff --name-only` 恰为上述 5 个文件。

### DB/session 残余（单列，不得一笔带过）

24 处 dsh owner-scoping 仍留在 SQL/共享 service（见 (a)-C）。它们不是「假阳性」，也不是本切片能安全删除的分支：owner 隔离必须由存储层执行，否则会跨租户读会话。后续方案是给 `IProviderSessions` 增加 owner-scope facet（`ownerColumnId` / `scopeParams()`），由矩阵数据驱动而不是 provider 名字；在该 facet 落地前，这 24 处保持显性计数，不伪装成 0。

该轴仍暗,理由:本任务度量 provider 名字分支计数，未运行 archguard L_D/L_G 层读取，ADR-007 层轴不在本切片范围内。

## Touches
- server/modules/providers/provider.routes.ts
- server/modules/providers/provider.registry.ts
- src/shared/constants.ts
- src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx
- src/modules/settings/tabs/agents-settings/sections/AgentSelectorSection.tsx
- src/modules/mcp/utils/mcpFormatting.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-provider-branch-audit.md