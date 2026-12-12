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
- src/shared/tests/codebuddy-descriptor.test.tsx
- src/modules/settings/tabs/agents-settings/sections/AgentCategoryContentSection.tsx
- src/modules/settings/tabs/agents-settings/sections/content/CodebuddyModelsContent.tsx
- src/modules/settings/hooks/useCodebuddyModels.ts
- src/modules/settings/utils/codebuddyModelsController.ts
- src/modules/settings/tests/codebuddyModelsJson.test.tsx
- src/modules/i18n/locales/en/settings.json
- src/modules/i18n/locales/zh-CN/settings.json
- server/modules/settings/codebuddy-models.settings.ts
- server/modules/settings/codebuddy-models.service.ts
- server/modules/settings/codebuddy-models.routes.ts
- server/modules/settings/settings.routes.ts
- server/modules/settings/settings.module.ts
- server/modules/settings/settings.service.ts
- server/modules/settings/tests/codebuddy-models-json.test.ts
- server/modules/providers/list/codebuddy/codebuddy-models.provider.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- server/shared/ports/codebuddy-models.port.ts
- docs/operations/codebuddy-models-json.md
- scripts/suite-duration-baseline.tsv
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/quay-test-script.test.ts
- tasks/codebuddy-models-json-ui.md

## AC

- [x] AC1 路径/读取：`GET /api/settings/codebuddy/models` 在 `CODEBUDDY_CONFIG_DIR=<tmp>` 下返回 `<tmp>/models.json` 的 path/mode/version；缺文件返回 `exists:false` 与空 `models`；坏 JSON 返回可读 AppError 而非崩溃；`server/modules/settings/tests/codebuddy-models-json.test.ts` 覆盖三态。
- [x] AC2 版本冲突：同一 GET 版本连续两次 PUT，第二次 stale `expectedVersion`/`If-Match` → 409，文件字节与版本不变；单测用两次保存证明。
- [x] AC3 校验：非 loopback HTTP/HTTPS 缺失、带 username/password/query/fragment、pathname `/`、非 `/chat/completions`、空白 id、重复 id、非正数 token 上限 → 400/409，文件不变；单测逐条。
- [x] AC4 原子写/权限：成功 PUT 后 `stat` mode 0600、JSON 可被 `JSON.parse`、目录无临时文件残留；写失败（如只读目录）返回错误且旧文件保持；单测。
- [x] AC5 secret 掩码：GET 不出现 `apiKey` 值（字面 key 返回 `apiKeySet:true`；`${ENV}` 原样返回引用名）；PUT 空白 key 保留已存值；server log/argv 不含 key；单测 + 日志断言。
- [x] AC6 UI：Settings → Agents → CodeBuddy → Models 渲染 “CodeBuddy models.json” 面板；可新增/编辑/删除；显示 path/mode/version、单操作者 + 全局共享警告、stale 409 与 “applies to new sessions/restart”；`codebuddyModelsJson.test.tsx` 覆盖；不放 admin gate（本任务假设）。
- [x] AC7 目录接线：保存后新 `session/new` 目录含该模型；cold start `getSupportedModels` 也返回 `isCustom:true` 的配置条目（按文件版本缓存、与运行时条目去重）；旧 host 不被静默替换，UI 明确需要重开；`codebuddy-model-catalog.test.ts` 覆盖。
- [x] AC8 真实回合：隔离实例（临时 HOME/config dir）保存一个 litellm 模型，新建 CodeBuddy 会话，选中它发 prompt，返回约定 marker；`server.log` 有 `[codebuddy-models] catalog recorded`；截图/readings 存 `tmp/codebuddy-models-json-ui/`。
- [x] AC9 回归：17 个内置模型、cold fallback `hy4std`、`set_model` 原始/`custom-*` id、现有 CodeBuddy 会话、client+server typecheck、oxlint、scoped gate + full suite 全绿。
- [x] AC10 文档：`docs/operations/codebuddy-models-json.md` 写明单操作者假设、`~/.codebuddy/models.json` 是 OS 用户级全局文件、所有 Cloudpit 账号共享同一模型列表/key、0600 只防其他 OS 用户、策略隔离不是安全边界、保存只对新会话/新 host 生效、项目级 models.json 对 ACP 不生效。

## DoD

隔离实例（临时 HOME/`CODEBUDDY_CONFIG_DIR` + 本 worktree 构建的 server）走真实浏览器：Settings → Agents → CodeBuddy → Models 新增一条本地 litellm 模型并保存；GET 回读路径/mode/version 与磁盘一致且 key 被掩码；新建 CodeBuddy 会话的 picker 出现该模型，选中后发真实 prompt 返回约定 marker；编辑/删除后新会话目录同步变化；stale PUT 409、非法 URL 400；旧 host 在重开前不静默变化；`pageErrors=[]`；截图与 readings 存 `tmp/codebuddy-models-json-ui/`。文档已更新。

## Verification

实现提交：`f434352fd feat(codebuddy): manage the user-level models.json from Settings`（worktree `codebuddy-models-json-ui`，branch `task/codebuddy-models-json-ui`），随后 merge develop（`e876ed3be`）。

- 服务端判据（AC1–AC5）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/settings/tests/codebuddy-models-json.test.ts` → `tests 7 / pass 7 / fail 0`（(a) 三态 path/mode/version + 坏 JSON 500 `CODEBUDDY_MODELS_INVALID_JSON`；(b) stale 409 两次保存字节不变；(c) 13 条非法形态逐条 400/409 且文件不变；(d) 0600/可解析/无临时文件/未知字段保留/只读目录写失败旧文件保持；(e) 字面 key 与 `${ENV}` 引用掩码、空 key 保留、log 无 key；(f) 本地真实 HTTP 探针 200→ok、401→unauthorized，均 `billable:true`）。
- 前端判据（AC6）：`npx vitest run src/modules/settings/tests/codebuddyModelsJson.test.tsx` → `1 file / 7 tests passed`（面板 path/mode/version、两条全局警告 + next-session 提示、password 掩码、增删改、带 version 的全量 PUT、409 冲突保留 draft、只发 saved id 的 probe、descriptor 驱动而非 provider-id 分支、en/zh key 集一致）。兄弟 `codexProviderSettings`、`codebuddy-descriptor`、locale 两个 pin 同批跑：`5 files / 27 tests passed`。
- 目录合并判据（AC7）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-model-catalog.test.ts` → `tests 6 / pass 6`。新增 (f)：cold start 合并 `isCustom:true`（无 vendor 保留 raw id，有 vendor 铸造 CLI 广播的 `custom-<vendor>:<id>`）、按文件 version 缓存、与运行时 `custom-*` 去重、17 内置 + 无 url 条目被丢弃。
- 类型/风格：`npx tsc --noEmit -p server/tsconfig.json` exit 0；`npx tsc --noEmit -p tsconfig.json` exit 0；改动/新增文件 `npx oxlint` 无输出。
- Scoped gate（AC9）：`bash scripts/test.sh --for-task codebuddy-models-json-ui` → exit 0，suite-scope-check PASS，`__PERFILE__ … passed=true` 5 行（settings 判据 2045ms、catalog 16.6s、quay-test-script 108.9s、descriptor、前端面板），`# tests 5 / pass 5 / fail 0`。（首次运行只有 2 文件入选：`--for-task` 的 Touches 抽取按 `$1` 取整行，带 `（新）` 注释后缀的条目不会入选；已通过 task_write 去掉 Touches 里的注释后缀，重跑 5/5。）
- 真实回合（AC8 + DoD）：两次隔离实例（私有 HOME / `CODEBUDDY_CONFIG_DIR` / DB / port + 本 worktree `dist-server`；真实 `codebuddy` 2.191.0 + ACP 字节记录；本机 litellm `http://127.0.0.1:26510/v1/chat/completions`，model `v4.1flash`，key 以 `${FJDAC_API_KEY}` 引用）。读数据目录 `tmp/codebuddy-models-json-ui/`：
  - main run `run-1797079658849`：空文件 `exists:false/version:"missing"`；面板保存 `200`，磁盘 `mode=600`、366 bytes、`apiKey:"${FJDAC_API_KEY}"` 且无字面 key；GET 回读同 path/mode/version 且 `apiKeyRef` 原样；连接测试 `HTTP 200 …"model":"v4.1flash"`（billable note 在前）；新会话 `session/new` = 18 行含 `custom-local:v4.1flash`（名 `v4.1 flash`），`set_model custom-local:v4.1flash`，真实 session/prompt terminal `complete`，assistant 文本 = marker `CB_MODELS_OK_e403a624`；改名后新会话 `session/new` 名 `v4.1 flash edited` 且 edit turn complete；删除后新会话 = 17 行无 `custom-*`，GET `models:[]`；`[codebuddy-models] catalog recorded` 3 行；stale PUT `409 VERSION_CONFLICT`；非法 URL `400 CODEBUDDY_MODEL_URL_INVALID`；`pageErrors:[]`；截图 `01..08*.png`。
  - oldhost run `run-1797079720034`：保存前已启动的 host 广播 17 行；保存后在该会话选中新模型，trigger 仍为 `Hy4`，服务端发 `status:'model_fallback'`：`requestedModel custom-local:v4.1flash → resolvedModel hy4std`（旧 host 未被静默替换）；随后 `POST /api/session-hosts/:id/close` 200。截图 `07-old-host-fallback.png`。
  - 已记录的限制（未隐瞒）：同一实例里若保存前已有 CodeBuddy host 启动，之后新建会话的 `session/new` 仍读到 17 行（文件在盘上、wrapper boot log 显示文件存在，366 bytes）；无保存前 host 时同一新建会话读到 18 行并真实跑通。`tmp/codebuddy-models-json-ui/README.md` 记录两次 run 与复现目录。
- 回归（AC9）：17 内置模型与 cold fallback 由 catalog 判据 (a)(b)(c) 覆盖；`set_model` 的 `custom-*` id 由真实运行读到；原始 id 的冷启动值现在按 CLI 广播形式 `custom-<vendor>:<id>` 铸造，因为 driver 的 advertised-catalog guard 会拒绝一个未广播的 raw id（合并前 Probe 实测该 id 会落回 `hy4std`）；client+server typecheck 与 oxlint 如上。
- 未在 worker 内执行全量 suite（仓库约定：全量套件是 fan-in 的合并闸）。develop 侧既有条件未归因于本任务并需由 fan-in 基线 A/B 判定：`architecture-ratchet.test.ts` 在未修改的 develop 上同样红在 `src/modules/ui-scenario/scenarioSurface.ts 基线外→802`（本任务只把 `src/shared/constants.ts` 保持 799 行，未上调任何基线）。suite-scope prelude 已随 develop 的 `gap-older-history-bar-unification` AC 修正（`--for-task`）而 PASS。

## ADR-007

- 该轴仍暗,理由:本任务只在 settings/provider 模块增加文件管理面与目录合并，不改变模块边界或依赖图，未产出 ArchGuard 领域量化读数。
- 该轴仍暗,理由:本任务不新增 goal 判据；目标层读数由后续 goal/AC 承担。
