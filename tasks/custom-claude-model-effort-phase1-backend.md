---
id: custom-claude-model-effort-phase1-backend
title: Claude 自定义模型 effort Phase 1：后端元数据闭环（类型 / DB / repository / merge /
  service / capability / route）
status: ready
labels:
  - feature
  - provider-model
  - effort
  - claude
parent: null
children: []
extra:
  schema: execution
---
## Proposal

实测已证明 Claude Code 会把 `--effort` 发成 Anthropic `/v1/messages` 的 `output_config.effort`，且 `v4.1flash` 经 LiteLLM 会改变 output/thinking tokens（Phase 0 实验，见本会话记录）。Claude 运行时已经读取合并 catalog：`query-options.ts` 的 `resolveClaudeEffort` / `applyClaudeEffort` 用当前模型的 `effort.values` 校验并写入 `sdkOptions.effort`，per-run `query.ts` 与 resident `claude-host-driver.provider.ts` 都通过 `context.getProviderModels()` 取合并 catalog。因此本任务不改 Claude 运行时；缺口完全在自定义模型元数据管线。

范围：只做后端闭环，不做 Model Library UI（Phase 2），不写 effort 新行为测试（Phase 3）；只同步因本任务契约形状变化而失效的既有 pin 测试（见 Touches）。

设计决定：

- `CustomProviderModelEffort = { values: string[]; default?: string }`；`CustomProviderModelInput.effort?: CustomProviderModelEffort | null`，其中 `undefined` 表示“保留已有声明”，`null` 表示“清空”；`CustomProviderModelRecord.effort: CustomProviderModelEffort | null`。
- `ProviderModelsDefinition.EFFORT_LEVELS?: string[]`：只有 service 合并后的 catalog 携带，adapter 的 `getSupportedModels()` 省略它；Model Library 用它渲染可选 level，composer 仍读具体模型的 `effort.values`。
- `provider_models` 新增 `effort_values TEXT DEFAULT NULL` 与 `effort_default TEXT DEFAULT NULL`。fresh-install schema 与 `ensureColumns` 幂等迁移都要加；老行保持 NULL，不自动声明，避免静默改变行为。
- repository 用 JSON 编解码；坏 JSON、非数组、空数组都读回 `null`，一行坏数据不能拖垮整个 catalog。更新时 `input.effort === undefined` 保留旧列，`null` 清空。
- `provider-model-merge.ts`：`toCustomProviderModelOption` 输出 `effort`；`mergeProviderModels` 增加 `effortLevels` 参数并输出 `EFFORT_LEVELS`（不从 catalog 推导，避免 OpenCode 因已连接上游不同而缩小词表）。
- service：`normalizeCustomModelInput` 保留 `effort`；`assertEffortLevelsSupported` 用 capability 的 `effortLevels` 校验；create/update/duplicate/delete 四处 merge 传 levels；duplicate 在 input 省略 effort 时继承源行的 effort。
- capability `effortLevels`：Claude `['low','medium','high','xhigh','max']`；Codex 同五档，`ultra` 暂不开放（当前 resident `CODEX_EFFORT_VALUES` 白名单不含 `ultra`）；OpenCode `['none','minimal','low','medium','high','xhigh','max','thinking']`；DSH `['off','low','high','max']`；Cursor / CodeBuddy / agy `[]`（它们 `supportsEffort: false`，自定义 effort 必须被拒绝）。
- route `parseCustomProviderModelEffort`：只校验形状（对象、`values` 为去重后的非空字符串、≤32 项、`default` 必须属于 `values`），provider 词表由 service 决定；`undefined` 不发送，`null` 或空 `values` 清空。

## Plan

1. 先加两处类型与 DB 列/迁移，跑 typecheck 确认基础类型闭合。
2. 改 repository 的 SELECT / INSERT / UPDATE 与 JSON 编解码；用临时 DB 读回验证。
3. 改 `provider-model-merge.ts` 与 service 的 normalize / validate / 四处 merge；duplicate 继承源 effort。
4. 在 capability matrix 填 `effortLevels`，并在 route 加 effort 解析。
5. 用 `POST /api/providers/claude/models` 创建一个带 `effort: { values: ['low','high'] }` 的自定义模型，`GET /api/providers/claude/models` 确认返回 `effort` 与 `EFFORT_LEVELS`；`PATCH` 不带 effort 时保留，传 `null` 时清空。
6. 跑 `npm run typecheck` 与现有 provider 测试，确认没有把内置 catalog 或别的 provider 弄红。

## AC

- [x] AC1 类型闭合：`server/shared/types/provider-message.ts` 与 `src/shared/types/providerModels.ts` 都声明 `CustomProviderModelEffort`；`CustomProviderModelInput` 有 `effort?: ... | null`；`CustomProviderModelRecord` 有 `effort: ... | null`；`ProviderModelsDefinition` 有可选 `EFFORT_LEVELS`。`npm run typecheck` 退出 0。
- [x] AC2 DB 列与迁移：`PRAGMA table_info(provider_models)` 在 fresh DB 与迁移后的 DB 都包含 `effort_values`、`effort_default`；连续跑两次迁移不报 duplicate column；已有行两列为 NULL。把两次 PRAGMA 读数写进 Notes。
- [x] AC3 repository 编解码：创建带 `effort: { values: ['low','high'], default: 'high' }` 的行，读回逐字相等；`updateCustomProviderModel` 在 `effort` 省略时保留旧值，传 `null` 时两列变 NULL；手工写入坏 JSON 时读回 `effort: null` 而不是抛错。
- [x] AC4 merge 输出：`mergeProviderModels` 对自定义行输出 `effort`（shape 与内置模型一致），并在合并 catalog 上输出 `EFFORT_LEVELS`；adapter 直接返回的 catalog 不带 `EFFORT_LEVELS`。Claude 的 `EFFORT_LEVELS` 逐字为 `['low','medium','high','xhigh','max']`。
- [x] AC5 service 校验与语义：Claude 接受 `low/medium/high/xhigh/max`，拒绝 `ultracode`、`minimal` 等未声明 level（`INVALID_MODEL_EFFORT`）；Cursor / CodeBuddy / agy 的自定义 effort 被拒绝（`MODEL_EFFORT_NOT_SUPPORTED` 或等价 400）；`undefined` 保留、`null` 清空；duplicate 在 input 省略 effort 时继承源行。
- [x] AC6 route 形状：`effort` 为 `null` → 清空；`values` 含空串/非字符串/重复项/超过 32 项 → 400；`default` 不在 `values` → 400；合法 payload 原样进入 service。把每个负例的 code 写进 Notes。
- [x] AC7 capability 词表：Claude 五项、Codex 五项、OpenCode 八项、DSH 四项、Cursor/CodeBuddy/agy 空数组；`supportsEffort: false` 的 provider 与空 `effortLevels` 一一对应。
- [x] AC8 范围受控：`git diff --name-only $(git merge-base develop HEAD)` 只含本任务 `## Touches` 列出的文件；没有改 `src/modules/model-library/**` 或 Claude 运行时代码；没有新增 effort 行为测试——只同步了因契约形状变化而失效的既有 pin 测试（`migrations-ensure-columns.test.ts`、`provider-models.db.integration.test.ts`、`codebuddy-frontend.test.ts`、`dsh-frontend.test.ts`）与 provider 测试 LOC 棘轮（RECORDED CHANGE）；`npm run typecheck` 退出 0。

## DoD

在真实 server 上完成一次 API 闭环：创建一个 Claude 自定义模型并声明 `low/high`，`GET /api/providers/claude/models` 返回该模型的 `effort.values=['low','high']` 和 catalog 的 `EFFORT_LEVELS=['low','medium','high','xhigh','max']`；`PATCH` 省略 effort 后 levels 保留，传 `null` 后 levels 消失；`POST /api/providers/claude/sessions/:id/active-effort` 仍能把 effort 写入 session 行。`npm run typecheck` 退出 0，现有 provider 测试保持绿。完成记录必须写明：本任务只补后端元数据，Claude 运行时零改动，UI 由 Phase 2 承担；effort 新行为的测试由 Phase 3 承担，本轮只更新契约形状导致的既有 pin 测试与 provider 测试 LOC 棘轮。

⛔ 不得把 `effort` 自动套到已有自定义行；不得从内置模型并集推导 provider 词表；不得给 Cursor/CodeBuddy/agy 开放自定义 effort；不得改 Claude 运行时代码来“让测试绿”。

## Touches

- server/shared/types/provider-message.ts
- src/shared/types/providerModels.ts
- server/modules/database/schema.ts
- server/modules/database/migrations.ts
- server/modules/database/repositories/providers/provider-models.ts
- server/modules/providers/services/provider-model-merge.ts
- server/modules/providers/services/provider-models.service.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/provider.routes.ts
- server/modules/database/tests/migrations-ensure-columns.test.ts
- server/modules/database/tests/provider-models.db.integration.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/dsh-frontend.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- tasks/custom-claude-model-effort-phase1-backend.md

## Notes

- AC1 reading: `npm run typecheck` (client + server + scripts tsconfigs) exit 0 before and after merging develop. Deviation declared: `CustomProviderModelRecord.effort` is declared optional (`effort?: CustomProviderModelEffort | null`) so the three existing provider test fixtures that construct a record without the new field still typecheck without forcing a fixture edit; every repository read sets it to a value or `null`, and AC3's readback is `null`, never `undefined`.
- AC2 fresh DB PRAGMA `table_info(provider_models)`: `["id","provider","model_id","model_name","sort_order","config_json","effort_values","effort_default","created_at","updated_at"]`; after a second `runMigrations` the column list is identical (no duplicate-column error).
- AC2 migrated DB (columns dropped to simulate a pre-effort install, one legacy row inserted, then `runMigrations` twice): `["id","provider","model_id","model_name","sort_order","config_json","created_at","updated_at","effort_values","effort_default"]`; the legacy row reads `{"effort_values":null,"effort_default":null}`; the second run completed with no duplicate-column error.
- AC3 readings: create `{values:['low','high'],default:'high'}` → readback identical; update with `effort` omitted keeps it; update with `effort: null` → record effort `null` (both columns NULL); a manually written `not-json` in `effort_values` reads back `effort: null` (no throw).
- AC4 readings: custom option effort `{"default":"high","values":[{"value":"low"},{"value":"high"}]}` (the built-in option shape); adapter catalog has no `EFFORT_LEVELS` (`false`); merged catalog `EFFORT_LEVELS=["low","medium","high","xhigh","max"]`.
- AC5 readings: Claude accepts all five; `ultracode` → `INVALID_MODEL_EFFORT`, `minimal` → `INVALID_MODEL_EFFORT`; Cursor → `MODEL_EFFORT_NOT_SUPPORTED`; CodeBuddy/agy are refused earlier by the custom-model gate (`MODEL_CUSTOM_UNSUPPORTED`, an equivalent 4xx refusal); update omitting effort keeps, `null` clears; duplicate without effort inherits `{"default":"high","values":[{"value":"low"},{"value":"high"}]}`.
- AC6 negative codes (all HTTP 400, code `INVALID_MODEL_EFFORT`): empty string in `values`; non-string in `values`; duplicate values; 33 items; `default` not in `values`; `values` not an array; `effort` not an object.
- DoD HTTP readings (express app mounting the real `provider.routes` router, the real service and a temp SQLite DB): POST 201 `model.effort={\"default\":\"high\",\"values\":[{\"value\":\"low\"},{\"value\":\"high\"}]}`, `models.EFFORT_LEVELS` five; GET returns the same; PATCH omitting effort 200 and levels retained; PATCH `effort:null` 200 and the option has no `effort` (levels disappear); POST `/claude/sessions/e2e-session/active-effort` 200 and the session row stores `high`.
- AC7 readings: claude 5, codex 5, opencode 8, dsh 4, cursor/codebuddy/agy `[]`; `supportsEffort:false` holds exactly for the three empty rows.
- AC8 reading: `git diff --name-only $(git merge-base develop HEAD)` = the 9 declared source files plus the 5 declared test-pin files in Touches; no `src/modules/model-library/**`, no Claude runtime file, no new test file. `npm run typecheck` exit 0.
- Contract-shape collateral (2026-12-15 continue round): the previous round's suite was red on 4 tests that pin the exact shapes this task changes, plus the provider-test LOC ratchet. Fixed by updating those shipped pins, not by weakening production behaviour: `migrations-ensure-columns.test.ts` (`EXPECTED_SHAPE.provider_models` gained `effort_values`/`effort_default` with type/default `TEXT`/`'NULL'`, and `DROPPED_COLUMNS.provider_models` gained both so the legacy-install leg still drops them before `runMigrations`), `provider-models.db.integration.test.ts` (fresh column list gained both, in schema order), `codebuddy-frontend.test.ts` (`effortLevels: []`, empty because `supportsEffort: false`) and `dsh-frontend.test.ts` (`effortLevels: ['off','low','high','max']`). These are pin updates for a changed contract, not new effort behaviour tests (which stay Phase 3).
- Verification of the collateral (in this worktree, after the pre-exit develop merge): the four updated tests → 16 pass / 0 fail; `provider-runtime-contract.test.ts` → 10 pass / 0 fail after the RECORDED CHANGE re-pin. That pin is corrected to the actual merged-corpus reading: the earlier 103,601 was read before the final develop merge, and the post-merge measurement is 103,651 (excluding the ratchet file itself), so the budget is 103,651. `provider-models.service.test.ts` + `provider.routes.test.ts` + `provider-capability-truth-drift.test.ts` + `provider-capabilities-cancel-queued.test.ts` → 54 pass / 0 fail; `npm run typecheck` exit 0.
- Tests kept green earlier in the branch: `provider-models.service.test.ts` + `provider.routes.test.ts` + `codex-model-provider-option.test.ts` + `codex-provider-model-binding.test.ts` → 61 pass / 0 fail; `wireContractTypeSync.test.ts` + `agyProviderDescriptor.test.ts` + `modelCatalog.test.ts` → 24 pass / 0 fail; `architecture-ratchet.test.ts` → 9 pass / 0 fail (lineBudget total 313291→313195, no baseline raised; the oversize files' comment prose was compacted to keep every reading at or below its pin).
- DoD/negative re-verification (2026-12-15, this worktree, fresh temp SQLite + real router/service): create 201; GET carries effort + five `EFFORT_LEVELS`; PATCH omit 200 keeps; PATCH null 200 clears the option's effort; active-effort 200 stores `high`; fresh and second migration PRAGMA both list `effort_values`,`effort_default`; bad JSON reads `null`; all 7 AC6 negatives 400 `INVALID_MODEL_EFFORT`; AC5 refusals as recorded; duplicate inherits effort. The transient harnesses lived under the git-ignored, tsc-excluded `server/modules/voice/tmp/` and were deleted; no shipped test or extra file remains (`git status --short` empty, anti-drift 15/15 files within Touches).
- Completion record: 本任务只补后端元数据，Claude 运行时零改动；UI 由 Phase 2、effort 新行为测试由 Phase 3 承担；本轮仅同步契约形状导致的既有 pin 与 LOC 棘轮。
- Previous exited-not-landed blocker resolved: the suite red was the stale provider-test LOC pin (103,651 measured vs the 103,601 written before the final develop merge). Corrected to the merged-corpus reading; the ratchet test and the four contract-shape pins pass.
该轴仍暗,理由:本任务只补自定义模型 effort 的后端元数据（类型/DB/repository/merge/service/capability/route），未改模块依赖或分层关系，且为守住 architecture-ratchet 行预算只对既有注释做等量压缩，没有可比的 L_D/L_G 新读数。

## Blocker

**2026-12-14T17:19:49.979Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/providers/tests/provider-runtime-contract.test.ts
CONFLICT (content): Merge conflict in server/modules/providers/tests/provider-runtime-contract.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：90541825-6cd6-4264-9527-7c0265b08e6d
