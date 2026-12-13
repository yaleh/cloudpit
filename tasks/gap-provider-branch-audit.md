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

## Plan
1. 用 instrument repair 的新判据列出 85 处完整清单，按 shared/DB/UI/routes/provider-owned 分类，标出合法 owner-scoping 与违规。
2. 第一切片：`provider.routes.ts` 的 7-id 硬编码列表改为 registry/descriptor 派生；settings UI 的 `AgentCategoryContentSection` / `AgentSelectorSection` 改为 `PROVIDER_DESCRIPTORS` 数据。
3. 第二切片（若安全）：`mcpFormatting` / `useChatProviderState` 的 provider 标签/能力分支改 descriptor。
4. DB/session 的 `provider === 'dsh'` owner-scoping 只做分类与建议，不在本任务强拆；记录残余与后续能力接缝。
5. 更新 `architecture-ratchet.baseline.json` 的 providerNameBranches 读数（只降不升），跑相关测试、typecheck、cycle、anti-drift。

## AC
- [ ] AC1 **清单可核**：85 处分支按类别列出，每处标 file:line 与合法/违规判断；贴完整清单。
- [ ] AC2 **第一切片落地**：`provider.routes.ts` 不再硬编码 7-id 列表；settings UI 两个 section 走 descriptor 数据；贴 diff 与 grep。
- [ ] AC3 **计数下降**：非测试 provider 分支从 85 降到 ≤70（或任务内记录的可复核目标）；`architecture-ratchet.test.ts` 的 providerNameBranches 只降不升；贴 before/after。
- [ ] AC4 **行为不变**：相关 settings/provider/UI 测试全绿；`npm run typecheck` exit 0；贴 tests/pass/fail。
- [ ] AC5 **结构**：`server-import-cycle-budget` / `frontend-import-cycle-budget` 全绿；无新环；贴读数。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-branch-audit --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
按真实 provider 能力改动对清理项排序。对首个 UI/路由切片记录真实提交、模块内外语义文件清单与变更前后计数，区分测试及生成文件；用该读数说明下一项清理的优先级。
贴出：(a) 85 处分类清单与合法/违规判断；(b) 第一切片 diff 与 grep；(c) 85→N 的读数与 ratchet 输出；(d) 测试/typecheck/cycle；(e) anti-drift。DB/session 残余必须单列，不得用「合法」一笔带过。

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