---
id: codebuddy-models-json-ui
title: CodeBuddy 自定义模型 UI：直接管理 OS 用户级 ~/.codebuddy/models.json（单操作者全局写）
status: ready
labels:
  - feature
parent: null
children: []
extra: {}
---
<!-- dedup-ref --> 机制去重：CodeBuddy provider 目前只有运行期目录（codebuddy-provider-m6-model-catalog / gap-codebuddy-model-catalog-refresh），没有任何自定义模型文件/UI；codex-provider-* 系列是 Codex provider registry，不是 models.json。本条机制是「CodeBuddy 原生 models.json 的直接管理 + 单操作者全局写」，与上述任务不重复。

## Proposal

**单操作者假设（本任务显式接受）**：UI 直接写 OS 用户级 `~/.codebuddy/models.json`（或在 `CODEBUDDY_CONFIG_DIR` 下的 `models.json`）。该文件是全局的：同一 OS 用户下所有 Cloudpit 账号共享模型与 key。UI 与文档必须写明这是策略隔离，不是安全边界；本任务不做 per-user config dir、不做 admin 角色、不做容器/OS 用户隔离。若未来要多用户隔离，另立任务。

**现状**：CodeBuddy descriptor 的 `modelConfigKind` 是 `'none'`、`supportsCustomModels:false`；通用模型库不画表单，服务端对自定义模型写 409；`CodebuddyProviderModels` 只记录 `session/new`/`load` 的运行时目录，cold start 只有 `hy4std`。但 CodeBuddy CLI 本身支持用户级 `~/.codebuddy/models.json`（OpenAI Chat Completions），实测其自定义模型会进入 ACP `session/new` 目录，`session/set_model` 接受原始 id 与 `custom-*` id，真实 prompt 均跑通。项目级 `.codebuddy/models.json` 对 `--acp` 不生效；`CODEBUDDY_CONFIG_DIR` 可重定位整个 config dir，`CODEBUDDY_AUTH_FILE_PATH` 可保持 auth 共享。

**目标**：在 Settings → Agents → CodeBuddy → Models 提供一个直接管理该文件的 UI：读取/写入、版本冲突、原子 0600、secret 掩码、URL 校验、可选的连接测试；保存后新 CodeBuddy 会话/新 host 能选中并真实跑通；旧 host 不被静默改变；文档写清单操作者与全局共享边界。

## Plan

1. 服务端新增 `codebuddy-models.settings.ts`：解析 effective path（`CODEBUDDY_CONFIG_DIR` 优先，否则 `~/.codebuddy/models.json`）、读/校验/版本 hash、原子写 0600、未知字段保留、secret 掩码。
2. 新增 `codebuddy-models.service.ts` + `codebuddy-models.routes.ts`：GET/PUT/POST test；PUT 用 `expectedVersion`/`If-Match`；空白 secret 保留已存值；URL/id/上限校验；test 走服务端最小 Chat Completions 探针（billable 标注，SSRF 校验）。
3. UI：descriptor 的 `modelConfigKind` 从 `'none'` 改为新的 `'codebuddy-models'`（类型 union 同线扩一项，不新增常量文件行，避开 799 行 oversize 棘轮）；`AgentCategoryContentSection` 按该值渲染 `CodebuddyModelsContent`；面板列出条目、增删改、显示路径/mode/version、单操作者警告、保存冲突与「applies to new sessions/restart」状态。
4. 目录接线：`CodebuddyProviderModels.getSupportedModels` 在运行时目录之外合并配置条目（`isCustom:true`，按文件版本缓存，去重）；cold start 也能在 picker 看到配置模型；`session/set_model` 使用原始 id（已实测可跑通）。旧 host 的运行时目录不静默替换，UI 提示重开/重启。
5. 文档与 i18n：`docs/operations/codebuddy-models-json.md` 写明单操作者假设、全局共享、策略隔离 vs 安全边界、secret/0600、生效时机；en + zh-CN settings locale。
6. 判据：服务端单测覆盖路径/版本/校验/secret/原子写；前端单测覆盖面板/冲突/掩码；provider 目录合并单测；真实隔离实例 DoD 跑真实 litellm 回合。

## Non-goals

不做 per-user `CODEBUDDY_CONFIG_DIR`、不做 admin 角色、不做容器/OS 用户隔离、不做多用户 key 归因；这些是后续任务。不做通用模型库的 `provider_models` migration；本任务走独立文件面板。不修改 CodeBuddy CLI 的 auth；`CODEBUDDY_AUTH_FILE_PATH` 只作为文档说明。

## Touches

- src/shared/constants.ts
- src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx
- src/modules/settings/tabs/agents-settings/sections/content/CodebuddyModelsContent.tsx（新）
- src/modules/settings/hooks/useCodebuddyModels.ts（新）
- src/modules/settings/utils/codebuddyModelsController.ts（新）
- src/modules/settings/tests/codebuddyModelsJson.test.tsx（新）
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- server/modules/settings/codebuddy-models.settings.ts（新）
- server/modules/settings/codebuddy-models.service.ts（新）
- server/modules/settings/codebuddy-models.routes.ts（新）
- server/modules/settings/settings.routes.ts
- server/modules/settings/settings.module.ts
- server/modules/settings/tests/codebuddy-models-json.test.ts（新）
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- docs/operations/codebuddy-models-json.md（新）
- scripts/suite-duration-baseline.tsv（新判据行；若撞 pin 按规范补）
- server/shared/tests/architecture-ratchet.baseline.json（若 oversize/ratchet 触发则 RECORDED CHANGE）
- server/shared/tests/quay-test-script.test.ts（若新文件让 unknown pin 触发则等量上调）
- tasks/codebuddy-models-json-ui.md（self-touch）

## AC

- [ ] AC1 路径/读取：`GET /api/settings/codebuddy/models` 在 `CODEBUDDY_CONFIG_DIR=<tmp>` 下返回 `<tmp>/models.json` 的 path/mode/version；缺文件返回 `exists:false` 与空 `models`；坏 JSON 返回可读 AppError 而非崩溃；`server/modules/settings/tests/codebuddy-models-json.test.ts` 覆盖三态。
- [ ] AC2 版本冲突：同一 GET 版本连续两次 PUT，第二次 stale `expectedVersion`/`If-Match` → 409，文件字节与版本不变；单测用两次保存证明。
- [ ] AC3 校验：非 loopback HTTP/HTTPS 缺失、带 username/password/query/fragment、pathname `/`、非 `/chat/completions`、空白 id、重复 id、非正数 token 上限 → 400/409，文件不变；单测逐条。
- [ ] AC4 原子写/权限：成功 PUT 后 `stat` mode 0600、JSON 可被 `JSON.parse`、目录无临时文件残留；写失败（如只读目录）返回错误且旧文件保持；单测。
- [ ] AC5 secret 掩码：GET 不出现 `apiKey` 值（字面 key 返回 `apiKeySet:true`；`${ENV}` 原样返回引用名）；PUT 空白 key 保留已存值；server log/argv 不含 key；单测 + 日志断言。
- [ ] AC6 UI：Settings → Agents → CodeBuddy → Models 渲染 “CodeBuddy models.json” 面板；可新增/编辑/删除；显示 path/mode/version、单操作者 + 全局共享警告、stale 409 与 “applies to new sessions/restart”；`codebuddyModelsJson.test.tsx` 覆盖；不放 admin gate（本任务假设）。
- [ ] AC7 目录接线：保存后新 `session/new` 目录含该模型；cold start `getSupportedModels` 也返回 `isCustom:true` 的配置条目（按文件版本缓存、与运行时条目去重）；旧 host 不被静默替换，UI 明确需要重开；`codebuddy-model-catalog.test.ts` 覆盖。
- [ ] AC8 真实回合：隔离实例（临时 HOME/config dir）保存一个 litellm 模型，新建 CodeBuddy 会话，选中它发 prompt，返回约定 marker；`server.log` 有 `[codebuddy-models] catalog recorded`；截图/readings 存 `tmp/codebuddy-models-json-ui/`。
- [ ] AC9 回归：17 个内置模型、cold fallback `hy4std`、`set_model` 原始/`custom-*` id、现有 CodeBuddy 会话、client+server typecheck、oxlint、scoped gate + full suite 全绿。
- [ ] AC10 文档：`docs/operations/codebuddy-models-json.md` 写明单操作者假设、`~/.codebuddy/models.json` 是 OS 用户级全局文件、所有 Cloudpit 账号共享同一模型列表/key、0600 只防其他 OS 用户、策略隔离不是安全边界、保存只对新会话/新 host 生效、项目级 models.json 对 ACP 不生效。

## DoD

隔离实例（临时 HOME/`CODEBUDDY_CONFIG_DIR` + 本 worktree 构建的 server）走真实浏览器：Settings → Agents → CodeBuddy → Models 新增一条本地 litellm 模型并保存；GET 回读路径/mode/version 与磁盘一致且 key 被掩码；新建 CodeBuddy 会话的 picker 出现该模型，选中后发真实 prompt 返回约定 marker；编辑/删除后新会话目录同步变化；stale PUT 409、非法 URL 400；旧 host 在重开前不静默变化；`pageErrors=[]`；截图与 readings 存 `tmp/codebuddy-models-json-ui/`。文档已更新。

## Verification

落地后逐条记录：

- 服务端判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/settings/tests/codebuddy-models-json.test.ts` → tests/pass/fail 逐字。
- 前端判据：`npx vitest run src/modules/settings/tests/codebuddyModelsJson.test.tsx` → Test Files/Tests 逐字。
- 目录合并判据：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` → tests/pass/fail 逐字。
- 类型/风格：`npx tsc --noEmit -p tsconfig.json`、`npx tsc --noEmit -p server/tsconfig.json`、oxlint 改动文件无输出。
- 真实回合：隔离实例 readings 记录 `models.json` path/mode/version、GET 掩码、picker 条目、prompt marker、`[codebuddy-models]` 日志、旧 host 行为；截图路径。
- 回归：scoped gate + full suite；若新测试文件/行触发 duration baseline / architecture ratchet / quay-test-script unknown pin，按仓库规范补行或 RECORDED CHANGE，不静默改基线。
- 未落地前本节保留为计划；落地后必须替换为真实读数，不能只写“已实现”。

ADR-007:

- 该轴仍暗，理由: 本任务只在 settings/provider 模块增加文件管理面与目录合并，不改变模块边界或依赖图，未产出 ArchGuard 领域量化读数。
- 该轴仍暗，理由: 本任务不新增 goal 判据；目标层读数由后续 goal/AC 承担。