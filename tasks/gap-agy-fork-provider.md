---
id: gap-agy-fork-provider
title: AgyForkProvider 与 anchor collector 接线新 app session（capability 保持 false）
status: ready
labels:
  - gap
  - feature
  - agy
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-agy-private-store-fork
goal_ac: AC-506
---
## Proposal

GOAL-062 AC-506。把 AC-505 的 branch private-store fork 接到用户可见的 provider 面：`AgyProvider` 增加 `IProviderFork` facet，`AgyForkProvider.forkSession` 调共享 branch 核并返回新的 provider id + target transcript 路径；history normalizer 给每轮最后一个 assistant 文本行盖 `forkAnchorId`（running 扣最后一轮，中断轮/未完成 tool 轮不盖），供前端 fork 按钮使用；`sessionsService.forkSessionById` 创建新的 app 行并复制 source 的 model/effort/permission/lifecycle/service_profile，设置 `forked_from_session_id`，**不写** `session_edit_fork_sources`（target 自包含），**不 retired** 源 provider id。

本任务只接 provider/anchor/app 行；`supportsSessionForking` 继续保持 `false`，直到 AC-507 的真实 app 验收通过。这样前端不会在真实验收前提前出现按钮，也不会出现“capability true 但 fork 失败”的状态。

<!-- dedup-ref -->
与 `gap-agy-private-store-fork`（AC-505）不同：那条实现 target 存储复制/截断；本条只接 provider facet、anchor collector 与 app 行，不重复存储事务。与 `gap-agy-edit-fork-frontend`（done）不同：那条是 native `session/fork` 的旧编辑 UI；本条是用户可见 fork 的 provider 接线。写前 `task_get gap-agy-fork-provider` 返回 not-found，ID 空闲。

## Plan

1. 新增 `server/modules/providers/list/agy/host/agy-fork.provider.ts`（或 `sessions/` 下的等价文件），实现 `IProviderFork.forkSession`：解析 source app session 的 provider id/jsonl path/project path，调 AC-505 的 `forkToNewConversation`，返回 `{ providerSessionId, jsonlPath }`；失败抛 `FORK_FAILED` / `FORK_NOT_SUPPORTED`，不得创建 app 行。
2. `AgyProvider` 挂 `readonly fork: IProviderFork`；capability 行保持 `supportsSessionForking: false`，只更新过时注释中的“旧 ACP fork”描述为“private-store branch fork 由独立任务接”。
3. `AgySessionsProvider.fetchHistory` 增加 `collectAgyForkAnchorIds`：按 turn 分组，每轮最后一个 assistant 文本行 `forkAnchorId = agy-assistant-<step>`；`running:true` 时扣最后一轮；`status` 中断/未完成 tool 轮不盖；user 行继续只带 `transcriptAnchorId`。provider 把 assistant step 向前映射到当前轮 `USER_INPUT` step（`step-<userStep>`）。
4. `sessionsService.forkSessionById` / `createForkedSession`：新 app 行写 `provider_session_id = targetId`、`jsonl_path = target`、`forked_from_session_id = sourceAppId`，复制 model/effort/permission/lifecycle 与 `service_profile_id`；不写 `session_edit_fork_sources`；源 app 行/provider id/transcript 不变。
5. `IProviderFork` 输入增加可选 `serviceProfileId`（或等价 app session 解析），`sessionProfileBindingDb.read(sourceAppId)` 取得 profile；`createForkedSession` 插入 `service_profile_id`，保证第一次 turn 用 source 的 gateway/profile。
6. 新增 `server/modules/providers/tests/agy-fork-provider.test.ts` 与扩展 `agy-read-facets.test.ts`：锚点、provider 返回、app 行字段、source 不变、capability false、无 ACP `session/fork`；更新 duration baseline / provider LOC / architecture baseline。

## AC

- [x] 目标判据：`bash -c 'f=server/modules/providers/tests/agy-fork-provider.test.ts; test -f "$f" || { echo "missing test: $f" >&2; exit 1; }; exec npx tsx --tsconfig server/tsconfig.json --test "$f"'` exit 0。
- [x] `AgyProvider` 暴露 `IProviderFork`；`AgyForkProvider.forkSession` 调共享 branch 核并返回 target provider id + target transcript 路径；全程不调用 ACP `session/fork`（fake ACP 断言 0 次）。
- [x] 锚点：每轮最后一个 assistant 文本行恰好一个 `forkAnchorId = agy-assistant-<step>`；user/narration/tool/reasoning 行没有；`running:true` 扣最后一轮；中断/未完成 tool 轮没有。
- [x] 新 app 行：`provider_session_id`、`jsonl_path`、`forked_from_session_id`、model/effort/permission/lifecycle/service_profile 全部指向 source 的继承值；`session_edit_fork_sources` 无新行；源 app 行、源 transcript sha、源 profile 不变。
- [x] Capability 时序：`supportsSessionForking` 仍为 `false`；前端不出现 fork 按钮（能力位门），但 provider 面已可被直接调用；负控制：把 capability 提前翻 true 且不接 provider → `forkSessionById` 409 `FORK_NOT_SUPPORTED`，测试红。
- [x] 失败路径：source 未产生 transcript、source running、target 存储失败、profile 缺失都返回可读错误且不创建 app 行；真实 `session/load` 由 AC-507 验收。
- [x] 静态门：`npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0；duration baseline 补行；行预算变化按 RECORDED CHANGE 更新 baseline。

## DoD

在 provider 层的真实/受控 ACP 运行中，两轮 agy 1.5.30 会话的第一轮 assistant 答复带 `forkAnchorId`；`forkSessionById` 创建新 app 行，指向 target provider id/transcript，继承 model/effort/permission/lifecycle/service_profile，源 app 行/transcript/profile 不变；`session_edit_fork_sources` 无新行；capability 仍 false，前端不出现按钮；无 ACP `session/fork` 帧。附锚点行、app 行字段、source sha、capability 读数、fake ACP 调用序列；仅 fake 单测绿或只加 provider 未接 app 行不算达成。

## 验证记录（AC-506）

- 目标判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-fork-provider.test.ts` → 8/8 pass，duration_ms=4507；扩展后的 `agy-read-facets.test.ts` → 18/18 pass。
- 静态门：`npm run typecheck` exit 0；`architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `provider-runtime-contract.test.ts` → 35/35 pass（无 `ratchet:` violation，仅 `可下调基线` hints）。
- 锚点读数：idle 两轮 transcript → `agy-assistant-1, agy-assistant-3`；third-turn running → `agy-assistant-1`；未完成 tool 轮 → 只有 `agy-assistant-1`，且 `turnInterrupted` 非空；user 行只有 `transcriptAnchorId`，thinking/tool 行无 `forkAnchorId`。
- provider 读数：assistant anchor `agy-assistant-1` 映射回 `USER_INPUT step 0`；fake ACP 调用序列 `authenticate,session/new,session/close`，`session/fork` 次数 = 0；返回 target `target-direct` + `conversationPaths(roots,'target-direct').full`。
- app 行读数：`sourceSha=0ae697282ba64129f01848b1ba68080afaab035c56b5cd9a1d5d1658ec8146d6`，`rowsBefore=1 rowsAfter=2`，`acpForkCalls=0`；新行 `provider_session_id=target-conv`、`jsonl_path=<target.full>`、`forked_from_session_id=agy-fork-source`、model=`gemini-4-hydrogen-high`、effort=`xhigh`、permission=`plan`、lifecycle=`resident`、service_profile=`google-official`；`session_edit_fork_sources` 无行；源 app 行/源 transcript sha/源私有存储指纹/源 profile 前后一致。
- capability 读数：`providerCapabilitiesService.getProviderCapabilities('agy').supportsSessionForking === false`；前端门 `const supportsSessionForking = Boolean(providerCapabilities?.[provider]?.supportsSessionForking)` 与 `onForkFromMessage={supportsSessionForking ? handleForkFromMessage : undefined}` 原样钉住；负控制（无 fork facet）→ `FORK_NOT_SUPPORTED` 且不建行。
- 失败路径读数：缺 transcript → `FORK_FAILED`；非法 anchor → `FORK_NOT_SUPPORTED`；存储抛错 → 包装为 `FORK_FAILED`；running source → `RUN_IN_PROGRESS`；profile 不可用 → `AGY_SERVICE_PROFILE_UNKNOWN`；never-ran → `FORK_SOURCE_NOT_READY`；不存在 → `SESSION_NOT_FOUND`——以上全部未创建 app 行。
- 受控 ACP 运行：使用真实 AC-505 私有存储复制 + fake ACP transport（仅 `session/new` 分配 target），无 ACP `session/fork` 帧；真实 app 两轮验收按 AC-506/AC-507 边界由 AC-507 承担。
- 该轴仍暗,理由:本任务只接 provider/anchor/app 行，未触发 archguard 双轴测量，真实 app 验收留给 AC-507。

## Touches

- tasks/gap-agy-fork-provider.md (self)
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/list/agy/sessions/agy-fork.provider.ts (new)
- server/modules/providers/list/agy/sessions/agy-fork-anchors.ts (new)
- server/modules/providers/list/agy/sessions/agy-sessions.provider.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/database/repositories/sessions/session-profile-binding.db.ts
- server/shared/types/interfaces.ts
- server/modules/providers/tests/agy-fork-provider.test.ts (new)
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
