---
id: codebuddy-resident-apply-selection
title: codebuddy resident 启动/每轮应用 model 与 permission mode（修复 bypass 被忽略、模型选择不生效）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

现场读数（2026-12-10，本机 :3001，会话 `cb4cc44a-3600-4719-b042-419b3ab5536f`）：sessions 行 `permission_mode=bypassPermissions`、`model=hy4std`，页面权限菜单 Bypass Permissions 打勾；但 CodeBuddy CLI 日志 `[tool-permission] ASK … mode=default` 共 23 次、`Approval dialog shown` 22 次。transcript 的 29 条 `function_call` 全部 `requestModelId=hy4flash-free`，CLI 日志写明 `agent='cli' has no explicit model (auto); resolved to default-marked='hy4flash-free'`。即 UI/DB 与 ACP 运行态不一致。

机制：`defaultResidentLaunchOptions()`（`server/modules/providers/services/resident-launch-options.service.ts:34-47`）组装了 `model`/`effort`/`permissionMode`，但 `CodebuddyHostDriver.startResidentSession()`（`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:326-339`）只取 `cwd` 并保存 `this.driverLaunch`；`ensureProviderSession()`（同文件 `:660-671`）也只取 `cwd`；`session/new`/`session/load`（`:684-688`、`:711-714`）不带 model/mode；`session/prompt`（`:563-566`）只发 text。`reconfigure()` 虽有 `session/set_model`/`session/set_mode`（`:260-270`），但 composer 的模型/权限模式选择不会调用它，只有 MCP `session_reconfigure` 路径会调。

本任务把选择应用起来：resident 默认 `bypassPermissions`（与 Claude/Codex/agy 的 resident 姿态一致，证据：`claude/lifecycle/resident-process.types.ts:181`、`codex/host/codex-host-driver.contract.ts:169`、`agy/host/agy-resident-launch.ts:279`），但用户显式选 `default`（Always Ask）必须仍然生效。`session/set_mode` 是权威入口（白名单校验并回 `current_mode_update`）；`session/set_model` 不校验，必须只把 advertised 列表内的 id 交出去，unadvertised 时回退并写 `model_fallback`。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m6-model-catalog`（done）不同：M6 只把 `session/new`/`load` 的目录记录到 model facet；本条把记录到的选择真正应用到 ACP 会话。
- 与 `codebuddy-provider-m4-frontend-capabilities`（done）不同：M4 只落能力矩阵与 picker；本条改 resident 的生效路径与默认姿态。
- 与 `codebuddy-reject-settles-tool-row` 不同：本条只做 model/mode 应用；拒绝行的终结由那条负责。

## AC

- [x] fake ACP（`server/modules/providers/tests/fixtures/fake-codebuddy.mjs`）的 `session/new` 公布 `models.availableModels=[hy4std,glm-5.4]`、`currentModelId=hy4std`、`modes.availableModes=[default,bypassPermissions]`、`currentModeId=default`；`turn.options` 为 `{model:'glm-5.4',permissionMode:'bypassPermissions'}`。断言 `session/set_model {modelId:'glm-5.4'}` 与 `session/set_mode {modeId:'bypassPermissions'}` 都在 `session/prompt` 之前发出，且该轮没有 `session/request_permission`（fake 只在 default 模式发 ask）。
- [x] 显式 `default` 臂：第二轮 `turn.options.permissionMode='default'`，断言 `session/set_mode {modeId:'default'}` 在 prompt 前发出，fake 发出一次 `session/request_permission`，测试客户端 allow 后工具真的执行（marker 落盘）；证明“显式 Ask”没有被默认 bypass 吃掉。
- [x] 能力默认臂：`providerCapabilitiesService.getProviderCapabilities('codebuddy').defaultPermissionMode === 'bypassPermissions'`，前端 `FALLBACK_PERMISSION_MODES.codebuddy` 的默认解析也是 `bypassPermissions`；把能力值改回 `default` 会让该测试红。
- [x] 模型回退臂：advertised 只有 `[hy4std]`，`turn.options.model='removed-model'`；断言对 `removed-model` 的 `session/set_model` 调用次数为 0，writer 上恰有一条 `kind:'status', status:'model_fallback'` 携带 requested/resolved，`session/prompt` 仍执行，`readSession().modelId === 'hy4std'`。
- [x] 模型变更臂：第一轮 requested `hy4std` 只发一次 `set_model`；第二轮 requested `glm-5.4`（advertised）发一次 `set_model glm-5.4`；第三轮同值不再发。断言 set_model 次数与值表驱动，而不是只看“有调用”。
- [x] `session/load` 臂：绑定已有 provider session id，fake 的 `session/load` 返回 modes/models；断言 load 之后、prompt 之前仍应用 `set_mode`/`set_model`，且历史回放边界不被当成新输出。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` exit 0；兄弟 `codebuddy-resident-acp` / `codebuddy-model-catalog` / `codebuddy-frontend` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：临时删掉 `applyTurnSelection` 的调用，AC1 必须因缺少 set_mode/set_model 而红；恢复后全绿，记录变异 diff。

## DoD

真实 codebuddy 2.190.0（本机已登录）跑一遍，不得只用 fake：建/恢复一个 `permission_mode=bypassPermissions`、`model=hy4std` 的 codebuddy resident 会话，发一轮含 Bash 的 prompt；读 CLI 日志，该会话不再出现 `[tool-permission] ASK tool=Bash mode=default`，页面不出现审批卡，transcript 的 `providerData.requestModelId` 是 `hy4std`（或至少有一条可见的 `model_fallback`，不能静默跑成 `hy4flash-free`）。随后把模式切到 `default` 再发一轮，必须恰好出现一次审批；把模型切到另一个 advertised id，再发一轮，transcript 的 requestModelId 随之改变。把原始日志行、transcript 行、页面截图贴进 Evidence。仅 fake 绿不算达成。

## Touches

- tasks/codebuddy-resident-apply-selection.md (self)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/host/codebuddy-model-recording.ts
- server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts
- server/modules/providers/services/provider-capabilities.service.ts
- src/modules/chat-session/hooks/useChatProviderState.ts
- src/modules/chat/tests/sessionPermissionMode.test.tsx
- server/modules/providers/tests/codebuddy-resident-selection.test.ts (new)
- server/modules/providers/tests/codebuddy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-model-catalog.test.ts
- server/modules/providers/tests/codebuddy-frontend.test.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv

## Evidence

- AC1（`codebuddy-resident-selection.test.ts` arm (a)，绿）：fake `session/new` 结果 `models.availableModels=[hy4std,glm-5.4]`、`currentModelId=hy4std`、`modes.availableModes=[default,bypassPermissions]`、`currentModeId=default`；turn.options=`{model:'glm-5.4',permissionMode:'bypassPermissions'}`；written 帧 `session/set_model{modelId:'glm-5.4'}` 与 `session/set_mode{modeId:'bypassPermissions'}` 各 1 条且索引 < `session/prompt`；inbound `session/request_permission` 0 条；marker `codebuddy-tool-marker.txt` 落盘，stopReason=end_turn。
- AC2（arm (b)）：第二轮 permissionMode='default' → `set_mode{modeId:'default'}` 1 条且在第二轮 prompt 之前；inbound `session/request_permission` 恰 1 条；测试客户端 allow 后 marker 落盘（工具真执行），end_turn；bypass 轮 ASK 计数 0。
- AC3（arm (c) + vitest）：`getProviderCapabilities('codebuddy').defaultPermissionMode === 'bypassPermissions'` 且在 permissionModes 内；静态读 `src/modules/chat-session/hooks/useChatProviderState.ts` 的 `FALLBACK_PERMISSION_MODES.codebuddy` 行首为 `bypassPermissions`；`npx vitest run src/modules/chat/tests/sessionPermissionMode.test.tsx` → `Test Files 1 passed / Tests 5 passed`（新增“codebuddy 新聊天默认 bypassPermissions（能力矩阵未加载时同）”臂）。
- AC4（arm (d)，`FAKE_CODEBUDDY_MODELS='hy4std'`）：requested `removed-model` → `session/set_model` 0 条（removed-model 0 条）；writer 恰 1 条 `kind:'status', status:'model_fallback'`，`requestedModel='removed-model'`、`resolvedModel='hy4std'`、`provider='codebuddy'`；prompt 仍执行、marker 落盘、`readSession().modelId==='hy4std'`、end_turn。
- AC5（arm (e)，值表驱动）：requested 序列 `[hy4std, glm-5.4, glm-5.4]` → set_model 次数 `[1, 2, 2]`，值序列 `['hy4std']` → `['hy4std','glm-5.4']` → 不变；最终 modelId=glm-5.4。
- AC6（arm (f)）：绑定 `restored-codebuddy-conversation`；written 含 `session/load`；`set_model{hy4std}` 与 `set_mode{bypassPermissions}` 均在 load 之后、prompt 之前；`readReplay().totalItems===2`；live writer 不含 `PLAIN` / `Reply with only the word PLAIN`（回放不进新输出）；live 答案 `LIVEREPLY` 仍渲染、end_turn。
- AC7：`npm run typecheck` exit 0（root + server + scripts 三个 tsc）；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-resident-selection.test.ts` → `tests 6 / pass 6 / fail 0`；兄弟同一 run `tests 51 / pass 51 / fail 0`（codebuddy-resident-acp 6、codebuddy-model-catalog 4、codebuddy-frontend 5、codebuddy-permission-bridge 9、codebuddy-contract 27）；`architecture-ratchet` 6/6（oversize/mutable/hook/providerName 五维读数无上调，仅 可下调基线 提示）；`server-import-cycle-budget` + `frontend-import-cycle-budget` 29/29；`quay-test-script` 20/20（duration baseline 覆盖 ≥90%，新测试文件已入基线 `1221	server/modules/providers/tests/codebuddy-resident-selection.test.ts`）。
- AC8（负控制）：临时删除 `codebuddy-host-driver.ts` dispatchTurn 中 `await applyCodebuddyTurnSelection(...)` 一行后，`npx tsx ... --test --test-name-pattern "(a) a turn applies"` → `pass 0 / fail 1`，红在原断言 `one model switch, before the prompt`（set_model 0≠1，set_mode 亦缺；fake 停在 default 模式导致 30s 审批等待超时）。变异 diff 即删除该行：`- await applyCodebuddyTurnSelection((method, params) => connection.request(method, params), session, turn.options ?? {}, writer);`。恢复后 6/6 全绿。
- DoD（真实 codebuddy 2.190.0，隔离实例 + 私有 HOME 的凭据副本；`health.buildSha === worktree HEAD === 210dcba899297980da0a00a6bfc53adf766c1f72`）：
  - 会话行：`provider_session_id=01a26098-8f2b-767f-972f-9715b7cd6220, model=hy4std, permission_mode=bypassPermissions`（app session 由产品 gateway mint，resident）。
  - 轮1（model=hy4std + permissionMode=bypassPermissions，Bash echo）：WS `permission_request` 帧 0 条；CLI 日志 `[tool-permission] ASK` 0 行；transcript 5 条 `requestModelId` 全为 `hy4std`（无 `hy4flash-free`）；工具输出 `Stdout: DOD_BYPASS_bfc9e284 … Exit Code: 0`。
  - 轮2（permissionMode=default）：恰 1 条 permission_request（requestId=`2b7210b1-dd59-4d9c-8e12-951962f29191`，经 `chat.permission-response allow=true` 放行）；CLI ASK 行 0→1，原始行：`[12/10/2026, 11:36:14 PM.369] [Warning] [pid=790143] [cbc-kw=TOOL] [tool-permission] ASK tool=Bash mode=default reason={"type":"default"} message="Approval required for Bash" command="echo DOD_DEFAULT_bfc9e284"`；工具输出 `Stdout: DOD_DEFAULT_bfc9e284 … Exit Code: 0`。
  - 轮3（model=hy4flash-free，另一 advertised id）：transcript `requestModelId` 由 9 条 `hy4std` 变为末尾 2 条 `hy4flash-free`；CLI `[ModelProvider] Sending request: agent=cli, model=hy4flash-free … sessionId=01a26098-8f2b-767f-972f-9715b7cd6220`。
  - 页面（真实 Chromium，登录后 `/session/<id>`）：`Permission required` 命中 0；截图 `/data/home/yale/work/codebuddy-selection-dod-evidence/run-1796916937879-session-no-card.png`（三轮 transcript 齐全，composer 模型标签 `Hy4 flash`，无审批卡）。
  - 原始 artifact（仓库外保留）：`/data/home/yale/work/codebuddy-selection-dod-evidence/run-1796916937879/`（CLI 日志 `cb-dod__9e1eee453bdd19035baaa6e50cfe02cd.log`、transcript `01a26098-8f2b-767f-972f-9715b7cd6220.jsonl`、server.log）与同级 `run-1796916937879-evidence.json`；采集探针是 worktree 内 gitignored 临时脚本 `tmp/dod-codebuddy-selection/probe.mjs`，不进入交付提交。
  - 已知跟随项（不在本任务 AC/Touches 内）：`codebuddy-real-app-acceptance.test.ts` 的 (d) 真实臂（仅 `CODEBUDDY_ACCEPTANCE=1` 运行，常规 suite 恒 skip）此前假定 composer 首轮即 default 模式才会弹审批卡；默认姿态改为 bypass 后该臂需先在 UI 选 Always Ask，属 AC-492 的跟随修复。

## ADR-007 暗轴记录
该轴仍暗,理由:本任务只改 codebuddy provider 内部的 ACP 选择应用、fake 夹具与前端默认回落，无新增跨模块依赖；architecture-ratchet 五维读数与 file-level SCC 预算均未上调，无新的 L_D/L_G 读数。
