---
id: codebuddy-capability-disclosure-ui
title: codebuddy 未支持能力的前端明示：能力矩阵驱动的 descriptor 措辞与缺席 UI（前端）
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - codebuddy-not-evaluated-capabilities
---
## Proposal

本任务只改 `src/` 下前端代码与前端测试，遵循 `.agents/skills/frontend-module-standards`（`@/` 源根导入、`type` 不用 `interface`、跨模块只经 `index.ts`、provider 差异一律走 `src/shared/constants.ts` 的 `PROVIDER_DESCRIPTORS`、共享定义按一处/多处落位与分组注释、测试放 owning module 的 `tests/`、不得在 hook/component 里塞业务规则与状态机、新增状态声明写明必要性、镜像 wire 形状需 TypeSync 判据）。能力表的后端读数由 `codebuddy-not-evaluated-capabilities` 提供；本任务不改 `server/`。

### 现场读数

- `src/shared/constants.ts:400` 已有 `alwaysAllowMode` 等 descriptor 字段；codebuddy 行 `:515-525` 写 `modelConfigKind:'none'`、`supportsCustomModels:false`、`showsUpstreamProviderRegistry:false`、`alwaysAllowMode:'scope'`。
- `src/modules/chat/ChatInterface.tsx:1514` 附近按 `supportsMessageEditing` 决定是否传 `onEditMessage`；`provider-capabilities.service.ts:330-392` 的 `supportsFiles:false`/`supportsEffort:false`/`supportsSessionForking:false`/`supportsCustomModels:false` 经 `GET /api/providers/capabilities` 下发，前端据此隐藏入口。
- 现状是「能力不支持 ⇒ 入口直接消失」：用户看到的是少一块 UI，而不是「此项该 provider 不支持」；对 `supportsSessionForking`（ACP `session/fork` → `-32601`）这类协议长期不支持的能力，隐藏会让人反复找入口，也不会知道原因。`codebuddy-provider-m4-frontend-capabilities`（done）落的是「false 能力的 UI 缺席」，本条是其后的明示层，不改后端能力值。

### 实现边界

1. 在 `PROVIDER_DESCRIPTORS` 加**数据驱动**的措辞/缺席说明字段（例如 `unsupportedCapabilityNotes`，按 capability 键索引），写清 codebuddy 各项 false 的原因；组件只读 descriptor 表，不得出现 `provider === 'codebuddy'` 或 `switch (provider)`。
2. 对至少一个长期不支持的能力（优先 `supportsSessionForking`，其次 `supportsCustomModels`）在会话菜单/设置里给出可见的「此 provider 不支持」说明或禁用态标签，而不是纯隐藏；入口仍不得可点击执行（保留 false 能力的 UI 缺席语义）。
3. 若该说明要显示后端能力矩阵的实时值，经 `src/shared/api`（`clientCore.ts`）集中定义端点；新增镜像 wire 形状按 `src/shared/tests/wireContractTypeSync.test.ts` 的模式加读两侧的 TypeSync 判据。
4. 任何状态/刷新节奏属业务规则，放 React-free controller 或既有 owner；不得在 oversized `ChatInterface.tsx` 加 `useState`/`useRef` 簇，不手写 external store / LRU / Clock；新增状态声明带必要性注释。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：M4 落能力矩阵、descriptor/logo/i18n 与 false 能力的 UI 缺席；本条只在 descriptor 上补「不支持的明示措辞」，不翻能力值、不改后端。
- 与 `codebuddy-not-evaluated-capabilities`（后端）互补：那条产出 measured/false 的读数，本条消费其结论做 UI 明示；`depends_on` 串行。
- 与 `codebuddy-mode-restore-guard` / `codebuddy-approval-quick-exit` 不同：那两条是权限模式的恢复期/运行期动作，本条是能力不支持的静态明示。
- 机制 grep：按 descriptor 不支持措辞 / 能力明示在 `tasks/*.md` 检索，无 todo/ready 任务认领。

## AC

- [x] `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts`（或新增精确 descriptor 判据文件）exit 0：新臂断言 `PROVIDER_DESCRIPTORS.codebuddy` 的明示字段存在且与能力矩阵的 false 项一一对应；把 descriptor 字段删掉或改错措辞即红。
- [x] 组件臂（`src/modules/chat/tests/` 或 `src/modules/settings/tests/` 的精确判据文件）exit 0：对 `supportsSessionForking:false` 的 provider 渲染出可见的不支持说明/禁用标签，且不存在可触发 fork 的可点元素；对 `true` 的 provider 不渲染该说明（不得回归 claude/codex）。
- [x] 静态门：`grep -rnE "provider ===? '" src/modules/chat src/modules/settings src/modules/chat-composer` 无新增命中；所有新增 import 为 `@/`、无新 `interface`、共享常量有注释与分组符、新增状态声明带必要性注释；`frontend-import-cycle-budget` 全绿；`npm run typecheck` exit 0。
- [x] 若新增镜像 wire 形状：TypeSync 判据读两侧且任一侧改字段名即红；如实写明复用还是新增条目。
- [x] 回归：`agyProviderDescriptor.test.ts`、`i18nMcpSettingsCompleteness.test.ts`、`sessionPermissionMode.test.tsx`、`codebuddyEditResend.test.tsx` 全绿。
- [x] 负控制：临时去掉 descriptor 字段的读取，AC1/AC2 必须红；恢复后全绿并记录变异 diff。

## DoD

真实运行页面上亲手走一遍（AGENTS.md UI 验证条款）：打开 codebuddy 会话的设置/会话菜单，截图证明不支持的能力有可读说明而不是神秘消失；再打开一个 claude 会话确认该说明不出现、入口照旧可用。截图存 `tmp/` 并贴进 Evidence。若 `scripts/scenarios/` 有可用场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；无场景则如实写明。遵守 frontend standards 的「Verify the result」十一条；仅单测绿不算完成。

## 架构轴（ADR-007）

该轴仍暗,理由:本任务只加 descriptor 展示数据与既有会话菜单/设置的接线，未拆分包边界或新增跨模块依赖边，L_D/L_G 无 before/after 可比读数

## Evidence

实现提交：`b5df796b4`（worktree `codebuddy-capability-disclosure-ui`，基于 develop `6773c6743`）。以下命令均在该 worktree 执行。

### AC1 — descriptor 与后端 false 项一一对应

- `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts` → exit 0，4/4。新增用例 (d) 从 `server/modules/providers/services/provider-capabilities.service.ts` 的 codebuddy 行读出 `supports*: false` 集合（`supportsEffort`/`supportsSessionForking`/`supportsCustomModels`），与 `PROVIDER_DESCRIPTORS.codebuddy.unsupportedCapabilityNotes` 的键集合 `deepEqual`，并逐字 pin 三条措辞；字段缺失或改写即红。descriptor 的 `supportsCustomModels:false` 与 note 同断言。

### AC2 — 会话菜单组件臂

- `npx vitest run src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx` → exit 0，3/3。用例渲染 shipped `SessionOptions`（经 `@/modules/sidebar` barrel）：
  - codebuddy（matrix `supportsSessionForking:false`）：菜单头出现 `[data-testid="unsupported-capability-note"]`，文本含 `session/fork` 与 `-32601`；note 内含 `button` 数为 0（不是第二个 fork 入口）；菜单无 `Fork session` 项，`forkCalls=0`。
  - claude（`true` 正对照）：无 note；`Fork session` 项出现且点击回调执行（`forkCalls=1`）。
  - 组件直读臂：codebuddy `supportsSessionForking` 渲染说明；claude 同一 prop 返回 null。

### AC3 — 静态门

- `grep -rnE "provider ===? '" src/modules/chat src/modules/settings src/modules/chat-composer` 仍为 13 条既有命中；`git diff develop -- <三个目录>` 的新增行中该模式为 0。
- 新增 import 全部 `@/`；新增文件无 `interface`（仅 `type`）；`constants.ts` 的新类型/字段带注释并置于既有 PROVIDER DESCRIPTORS 分组内；无新增状态声明。
- `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/frontend-import-cycle-budget.test.ts server/shared/tests/architecture-ratchet.test.ts` → 21/21 通过（目录/模块/文件/实体四级环均为既有读数；`constants.ts` 794 行、新组件 46 行，均未触 800 行门）。
- `npm run typecheck` → exit 0（tsconfig / server / scripts 三份）。
- `npx oxlint <8 个改动文件>` → exit 0。
- `npm run build:client` → exit 0（`✓ built in 25.09s`）。

### AC4 — wire 形状

未新增镜像 wire 形状：说明文本复用 `PROVIDER_DESCRIPTORS` 的静态数据，能力布尔仍由后端矩阵下发；判据只读后端源文件做对应性校验，没有新增 `src/shared/api` 端点，也没有新增 TypeSync 条目。

### AC5 — 回归

`npx vitest run src/modules/settings/tests/i18nMcpSettingsCompleteness.test.ts src/modules/chat/tests/sessionPermissionMode.test.tsx src/modules/chat/tests/codebuddyEditResend.test.tsx` → 18/18 通过（连同 AC1 的 `agyProviderDescriptor.test.ts` 共 4 个回归文件全绿）。

### AC6 — 负控制

变异：从 `src/shared/constants.ts` 的 codebuddy 行删掉整个 `unsupportedCapabilityNotes` 块（diff 为 11 行删除）。同一命令 `npx vitest run src/shared/tests/agyProviderDescriptor.test.ts src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx` → exit 1，3 failed / 4 passed：AC1 的深比较失败、AC2 的 `findByTestId` 超时与直读臂空文本失败。`git checkout -- src/shared/constants.ts` 复原后同命令 7/7 通过，`git status` 干净。

### DoD — 真实页面（隔离实例）

- 实例：`node scripts/acceptance-instance.mjs start --worktree <worktree> --state-dir <worktree>/tmp/dod-instance --candidate b5df796b4…` → `{"ok":true,"state":"running","url":"http://127.0.0.1:2463","buildSha":"b5df796b4…"}`；client/server build 均由该 commit 构建（`clientBuildInfo.gitSha == b5df796b4…`）。隔离 HOME/DB/systemd 服务名 `cloudpit-acceptance-df679484e96d0723`；采完 `stop` → `residuals` 全 0。
- 该实例是 fresh DB，故在隔离库中注入一行 codebuddy 会话用于展示（`custom_name='CodeBuddy capability disclosure'`，project 为 fixture project）；结论来自 shipped UI + shipped descriptor，不依赖该行的其它字段。实例内 CodeBuddy 未登录，故不跑真实 codebuddy 轮次。
- Playwright（真 Chromium，非 jsdom）脚本 `tmp/dod-evidence/drive-menu.mjs`，输出 `DO_D_UI_OK`：
  - `01-codebuddy-session-menu.png`：选中 codebuddy 会话后打开会话菜单，头部可见 “Not supported: CodeBuddy ACP answers session/fork with -32601 (method not found); session/resume reopens the same conversation, not a copy.”，菜单内无 Fork session 项；脚本断言 note 文本含 `-32601`、fork 项数 0、note 内 button 数 0。
  - `02-claude-session-menu.png`：claude 会话菜单无该说明，`Fork session` 项存在（脚本断言 note 数 0、fork 项 ≥1）。
  - `03-codebuddy-settings.png`：Settings → Agents → CodeBuddy → Account 渲染三条原因（effort / session-fork / custom-model）；脚本 `tmp/dod-evidence/drive-settings.mjs` 输出 `SETTINGS_UI_OK`。
- `scripts/scenarios/` 现有场景仅 `agy-resident-address`、`agy-thought-rows`、`agy-turn-row-parity`、`composer-draft-rewrite`，没有一个覆盖 provider 能力明示，故未跑 `ui-scenario.mjs`（如实记录，不伪造报告）。

### 与声明的落位差异

Touches 原声明 `src/modules/settings/ui/UnsupportedCapabilityNote.tsx`。实现改为 `src/shared/ui/UnsupportedCapabilityNote.tsx`：该组件同时被 sidebar 的会话菜单与 settings 的 Agents→Account 使用，按 frontend standards 的「两个以上 feature module 使用才进 shared/ui」规则，shared/ui 是唯一合规落位；settings/ui 单消费会违反 owner 规则。

### 本轮修复（2026-12-12，round 2）

上一轮 suite 红的两条逐条复现并处理：

1. `src/modules/sidebar/tests/debugAgentIdentity.test.tsx` — **本任务的真实回归**：`SessionOptions` 对每个 provider 渲染 `UnsupportedCapabilityNote`，而 `PROVIDER_DESCRIPTORS[provider]` 对运行期 id（control 臂的 `claud`、`debug`；ADR-003 decision 2 使运行期 id 宽于 `LLMProvider`）为 `undefined`，裸成员访问抛 `Cannot read properties of undefined (reading 'unsupportedCapabilityNotes')`。组件改为可选链读取；未知 id 与「descriptor 未写措辞」同读（返回 null），control 臂的空白读数保持不变。`npx vitest run src/modules/sidebar/tests/debugAgentIdentity.test.tsx` → 3/3 通过。
2. `server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts` — 与本任务 delta 无代码关联（合并后 worktree 树 = develop + 本任务前端文件）；复现为负载时序，不是断言失败：该文件旧的 `TURN_TIMEOUT_MS=30s`，而本机（load average ~20–33，且另一条全量 suite 并发）每个 per-run round 实测约 30s，首轮 `complete` 帧落在旧边界之后，`sendRound` 读成死轮并在 `frame.exitCode` 抛 TypeError。同一文件单独直跑三次：30s 两次红（round 1 / round 2 超时），120s 一次绿（97s，全部 `[readings]` 完整）。develop 在本轮合并时已独立抬到 TURN 120s / case timeout 540s；冲突按语义并集处理（TURN 120s、BUDGET 420s、保留 develop 的 540s 与注释依据）。`node --import tsx --test <file>` → 1/1 通过，`duration_ms=101911.9`，`[readings] elapsed=97804ms`。
- 合流后复跑：6 个前端判据文件 28/28 通过（`agyProviderDescriptor`、`codebuddyCapabilityNotice`、`debugAgentIdentity`、`i18nMcpSettingsCompleteness`、`sessionPermissionMode`、`codebuddyEditResend`）；`frontend-import-cycle-budget` + `architecture-ratchet` 21/21；`provider === '` 新增命中 0（总数 13）；`npm run typecheck` exit 0；oxlint 9 个改动文件 exit 0。

## Touches

- tasks/codebuddy-capability-disclosure-ui.md (self)
- src/shared/constants.ts
- src/shared/ui/UnsupportedCapabilityNote.tsx (new)
- src/shared/ui/index.ts
- src/modules/sidebar/index.ts
- src/modules/sidebar/projects/SessionOptions.tsx
- src/modules/settings/tabs/agents-settings/sections/content/AccountContent.tsx
- src/shared/tests/agyProviderDescriptor.test.ts
- src/modules/chat/tests/codebuddyCapabilityNotice.test.tsx (new)
- server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts (load-bound repair merged with develop's own change; no code relation to this task's delta)

## Blocker

**2026-12-11T18:47:20.282Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=33903 server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts passed=false end_ms=1797014048901 [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,src/modules/sidebar/tests/debugAgentIdentity.test.tsx,server/modules/providers/tests/claude-peer-name-follows-ai-title.test.ts,src/modules/sidebar/tests/debugAgentIdentity.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：ad8d6366-a103-453a-9141-9e89fa831969
- 处理结果（2026-12-12 round 2）：debugAgentIdentity 为真实回归已修（未知 provider id 可选链）；peer-name 为负载时序，单跑 120s 绿（97s），并与 develop 自己的同类修正合流。见 Evidence「本轮修复」。
