---
id: gap-agy-slash-commands-available-commands-not-surfaced
title: agy 斜杠菜单看不到 ACP 公布的命令、技能源漏掉插件与 builtin：available_commands_update 被丢弃 +
  AgySkillsProvider 只扫 .agents/skills 且命令带 $ 前缀
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

在本会话 `76bbf51c-b326-4f60-bae6-9c29ca7239a3` 上实测到的三处断点，A / B 两臂必须在同一个任务里一起打通，因为二者最终落在同一个前端斜杠列表上（缺任何一臂，`/q` 与 `/s` 仍然查不到 agy 自己的命令）。

### 实测量（2026-12-09，本机）

| 检查 | 读数 |
|---|---|
| `agy -p '/skills'` | 22 条技能，含 `quay:execute`、`quay:directive`、`swarm` |
| ACP `session/new` → `available_commands_update` | 25 条命令（探针见 `/tmp/agy-slash-probe/probe.mjs`）：goal、compact、schedule、browser、plan、grill-me、learn、quay:execute … swarm |
| `~/.gemini/antigravity-cli/log/acp-server-20261209_142014-1243255.log:71` | `Advertising 25 slash commands for session 76bbf51c-…` |
| agy TUI（tmux 里手工验证） | `/q` → `/quay:drivers /quay:execute …`；`/sw` → `/swarm`，TUI 内正常 |
| `AgySkillsProvider.listSkills({workspacePath:'/data/home/yale/work/claudecodeui'})` | 只有 2 条：`$backend-module-standards`、`$frontend-module-standards` |
| `.claude/commands`、`~/.claude/commands`、`~/.agents/skills` | 均不存在 |

### 三处根因（行号已核对）

1. **ACP 公布的命令被就地扔掉**：[agy-acp-normalize.ts L225-L236](file:///data/home/yale/work/claudecodeui/server/modules/providers/list/agy/acp/agy-acp-normalize.ts#L225-L236) 对 `available_commands_update` 直接 `return []`，注释写「the driver may read them later」，但全仓库除了归一化器、`agy-contract.test.ts:260-266` 与一帧夹具之外，没有任何代码读 `availableCommands`（grep 证实）。更早的一层同样丢：[agy-host-driver.provider.ts L506-L514](file:///data/home/yale/work/claudecodeui/server/modules/providers/list/agy/host/agy-host-driver.provider.ts#L506-L514) 的 `client.onUpdate` 在没有进行中回合（`!active?.writer`）时提前 `return`，而该帧恰恰在 `session/new` 之后、无回合时到达。
2. **`/api/commands/list` 只有 6 条硬编码命令**：[commands.routes.ts L232-L271 `builtInCommands`](file:///data/home/yale/work/claudecodeui/server/modules/commands/commands.routes.ts#L232-L271) = `/help /models /cost /memory /config /status`，路由在 L453-L480 再扫 `.claude/commands`（本机不存在）。这解释了 `/q` 无结果、`/s` 只剩 `/status`。
3. **技能源过窄且前缀是 `$`**：[agy-skills.provider.ts L30-L63](file:///data/home/yale/work/claudecodeui/server/modules/providers/list/agy/agy-skills.provider.ts#L30-L63) 只扫 `{workspace}/.agents/skills`、`{dirname}/.agents/skills`、`{repoRoot}/.agents/skills`、`~/.agents/skills`，全部 `commandPrefix: '$'`；漏掉 `~/.gemini/config/plugins/quay/skills`（12 个目录：drivers、execute、extension-point-refactor、init、loop-driver、quay-directive、quay-file-task、quay-native-methodology、quay-recover-dispatch、quay-task-operator、quay-task-to-plan、quay-webui-bootstrap-methodology）与 `~/.gemini/antigravity-cli/builtin/skills`（18 个目录，`native_swarm` 的 `name:` 是 `swarm`）和 `builtin/contrib/skills`（`document_deliverables`）。前端 [filterSlashCommands L94-L127](file:///data/home/yale/work/claudecodeui/src/modules/chat-composer/hooks/menus/useSlashCommands.ts#L94-L127) 把查询拼成 `/<query>` 再 `startsWith`，所以 `$name` 这类命令永远不可能被 `/` 查询命中（只在空查询时可见）。

### A 臂：把 ACP 公布的命令接出来

1. `agy-acp-normalize.ts`：新增导出读取器（形如 `readAgyAcpAvailableCommands(update): ProviderCommand[] | null`），把 `availableCommands[]` 的 `name` / `description` 规范化；`normalizeAgyAcpUpdate` 仍返回 `[]` 行（它不是 transcript 行），但注释改成「已被读取器取走」，并在 `onDropped` 之外另有一条可断言的路径（不要把回落分支改成丢弃）。
2. `agy-resident-state.ts`：在 `AgyResidentSession` 上新增 `availableCommands: ProviderCommand[] | null` 字段，`createAgyResidentSession` 初始化为 `null`，并加一个写入函数（按 appSessionId 定位后存）。
3. `agy-host-driver.provider.ts`：在 `client.onUpdate` 里，**在** `active?.writer` 提前返回**之前**处理 `available_commands_update` —— 帧到达时通常没有回合，这是当前丢失的真正原因；存到对应驻留会话，再走原有的归一化与 writer 路径。
4. 新 facet：`server/shared/types/interfaces.ts` 加可选 `readonly commands?: IProviderCommands`（与 `shell` / `tokenUsage` 同形：`listCommands(options?): Promise<ProviderCommand[]>`），`ProviderCommand` 形状（`name`、`description?`）放 `server/shared/types/provider-contract.ts`；`agy.provider.ts` 挂载实现。
5. 路由：`server/modules/providers/provider.routes.ts` 新增 `GET /api/providers/:provider/commands`，镜像 L780-L787 的 `/skills` 路由（`parseProvider` + `asyncHandler` + `createApiSuccessResponse({ provider, commands })`），经新的 `services/provider-commands.service.ts` 分发到 facet。`?sessionId=` 给定时只读该驻留会话；不带时返回所有驻留会话的命令按 `name` 去重后的并集（composer 一次拉取即可，hook 不需要新增 sessionId 参数）。未挂载 facet 或尚无读数的 provider 返回**空数组**而不是报错，前端可以无条件合并。

### B 臂：拓宽技能源并把命令改成 `/`

1. 现有四个 `.agents/skills` 根保留，`commandPrefix` 从 `'$'` 改为 `'/'`。
2. 新增插件根 `~/.gemini/config/plugins/*/skills`（枚举 plugins 目录下带 `skills/` 子目录的插件），用 `commandForSkill: (name) => '/quay:' + name`（命名空间取插件目录名），并带 `pluginName` / `pluginId`。
3. 新增 `~/.gemini/antigravity-cli/builtin/skills` 与 `~/.gemini/antigravity-cli/builtin/contrib/skills`，`commandPrefix: '/'`。`builtin/plugins/swarm` 下没有 `skills/` 目录（只有 `sidecars/`），按规格不列入。
4. 三个 `native_swarm*` 目录的 `name:` 都是 `swarm`，会产生三条 `/swarm`；前端 `dedupeProviderSkills` 已按 `command` 去重，实现不必在 provider 侧再处理，但测试要断言最终可执行的 `/swarm` 只有一条。
5. 前端 `filterSlashCommands`：查询侧保留 `/<query>`，同时允许带前导 `$` 的命令名命中 `/` 查询（比较前把两侧的前导 sigil 归一化），这样 codex 的 `$` 命令与历史遗留的 `$` 技能也能被 `/` 查询到。
6. 前端合并：`src/shared/api/clientCore.ts` 在 `api.providers` 下新增 `commands(provider, { workspacePath, sessionId })`；`useSlashCommands` 的 `fetchCommands` 同时拉 `api.commands.list`、`api.providers.skills`、`api.providers.commands`，把 ACP 命令（裸名，如 `goal`）补成 `/goal` 后与 skills/custom 一起排序去重；这类命令 app 不能自己执行，选中时按「插入输入框」处理（与 skill 同路径，`isSkillCommand` 需覆盖这个新类型）。

<!-- dedup-ref -->
与 `agy-provider-m1-read-facets` 及 `gap-claude-plugin-skills-scan-all-cache-versions`、`gap-claude-plugin-skills-ignore-foreign-install-scope` 均为**不同机制**：前者的机制是「创建一个新 facet（`AgySkillsProvider`）」，本任务的机制是「改写该 facet 的源集合 + 把 ACP 公布的命令接出来」；后两条属 claude 插件缓存记录筛选，与 agy 的技能根无关，三者均已 `done`，不作前置。

合并判定：**无 merge 候选**（按机制 grep `available_commands_update` / `availableCommands` / `AgySkillsProvider` 在 `tasks/*.md` 均无命中；对 `agy-acp-normalize.ts`、`agy-resident-state.ts`、`agy-skills.provider.ts`、`provider.routes.ts`、`useSlashCommands.ts` 逐文件跑 `grep -lF <path> tasks/*.md | xargs grep -lE '^status: (todo|ready)$'` 全为空）。A 与 B 的验收互相独立，但用户要求一次落地：用户的原始指令是「按 A+B 全部落地」，故单任务，不拆。

本机缺 `task-granularity-advice.js` 与 `task-schema-check.js`（`~/.local/share/quay/scripts/dist/` 只有 `driver-runtime.js`），立案时用的是技能里给的 grep 备用配方与手工形状核对。

## AC

- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-contract.test.ts` exit 0：新增一臂用已提交夹具 `acp-session-update-available-commands` 驱动新读取器，断言解析出 **9** 条命令（`goal, compact, schedule, browser, plan, grill-me, learn, agy-customizations, antigravity-guide`）、每条都有非空 `name` 与 `description`，且该 `sessionUpdate` 不进入 `onDropped`（被有意读取，不是未知帧）；既有六类 ACP 帧与三类 headless 事件臂不回归。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` exit 0：新增 fake-agy 臂让假可执行文件在 `session/new` 之后、**无回合进行**时发 `available_commands_update`，断言 driver 把它存到该 appSessionId 的驻留会话并可读回同样条目——即 `active?.writer` 提前返回不再吃掉该帧。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider.routes.test.ts` exit 0：新臂 `GET /api/providers/agy/commands` 返回 `{success:true,data:{provider:'agy',commands:[…]}}`；`?sessionId=<appSessionId>` 只返回该会话的条目；不带 sessionId 时两条会话的同名命令只出现一次；未挂载 facet 的 provider 返回空 `commands` 数组且 HTTP 200。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exit 0：重写 skills 多根臂，HOME 沙箱里放 `~/.agents/skills/user-skill`、`<workspace>/.agents/skills/workspace-skill`、`~/.gemini/config/plugins/quay/skills/execute`、`~/.gemini/antigravity-cli/builtin/skills/native_swarm`、`builtin/contrib/skills/document_deliverables`，断言命令恰为 `/user-skill`、`/workspace-skill`、`/quay:execute`、`/swarm`、`/document_deliverables`；任何返回项的 `command` 都不以 `$` 开头。
- [x] `npx vitest run src/modules/chat-composer/tests/slashCommandMatching.test.ts` exit 0（新文件，两臂）：① 纯过滤臂——命令集含 `/quay:execute`、`/swarm`、`/goal`、`$workspace-skill`、`$legacy-skill`，查询 `q` 命中 `/quay:execute`，查询 `s` 命中 `/swarm`，查询 `workspace` 命中 `$workspace-skill`（`$` 前导不再被 `/` 查询挡掉），查询 `quay:` 仍按命名空间前缀收窄；② hook 臂——mock `@/shared/api`，`api.providers.commands` 返回裸名 `[{name:'goal'},{name:'swarm'}]`，`renderHook(useSlashCommands)` 后 `slashCommands` 含 `/goal`、`/swarm`（已补前导 `/`），且与 skills 同名时只留一条。
- [x] `grep -c "commandPrefix: '\$'" server/modules/providers/list/agy/agy-skills.provider.ts` 输出 `0`。
- [x] `grep -n "available_commands_update" server/modules/providers/list/agy/acp/agy-acp-normalize.ts server/modules/providers/list/agy/host/agy-host-driver.provider.ts` 两处均命中：归一化器有读取器出口，driver 有在 `active?.writer` 判断之前的分支（用于证明帧不再被提前 `return` 吃掉）。
- [x] `npm run typecheck` exit 0。

## DoD

真实页面走一遍，不能只靠单测：起本机 dev server（`:3001`）并在 agy 会话里亲手打开命令菜单——输入 `/` 出现 agy 公布的命令（`/goal`、`/browser` 等）与 12 条 `/quay:*` 插件技能；输入 `/q` 出现 `/quay:execute` 一类、`/s` 出现 `/swarm`、`/g` 出现 `/goal`；选中其中一条插入输入框且不触发执行。截图存 `tmp/` 并贴进 Evidence。仓库内若存在斜杠菜单场景，同时跑 `node scripts/ui-scenario.mjs <scenario.json> …` 并贴出 JSON 报告与检查点截图；`scripts/scenarios/` 目前只有 `agy-thought-rows.json`、`agy-turn-row-parity.json`、`composer-draft-rewrite.json`，没有斜杠菜单场景，届时仍不存在就在 Evidence 里写明。

A 臂的落地判据是「运行中的真实 agy 进程把命令送到页面」：本机 `~/.gemini/antigravity-cli/log/acp-server-*.log` 里 `Advertising N slash commands` 的 N 随启用技能变化（实测 23 与 25 都出现过），因此验收只要求「非空且含 `quay:` 形状的名字」，**不得**把 25 写死进断言。

只加后端路由、只改前缀、或只让单测变绿而页面仍然看不到命令，都不算完成。实现遵循 `.agents/skills/backend-module-standards`（路由只做解析/校验/调用服务/翻译响应，跨模块经 `index.ts`）与 `.agents/skills/frontend-module-standards`。

## Evidence

实现提交：`55a5c26c2`（feature）+ `f8b73074f`（架构棘轮基线）；随后 `git merge --no-edit develop` 合入 `070b10304`。

### AC 逐条读数（2026-12-09，本 worktree）

- agy-contract：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-contract.test.ts` → tests 14 / pass 14 / fail 0。新臂用夹具 `acp-session-update-available-commands` 读出 9 条（goal, compact, schedule, browser, plan, grill-me, learn, agy-customizations, antigravity-guide），每条 name/description 非空；`normalizeAgyAcpUpdate` 返回 `[]` 且 `onDropped` 未被调用。
- agy-resident-acp：同一命令 → tests 8 / pass 8 / fail 0。fake-agy 在 `session/new` 回复之后、`session/prompt` 之前发 `available_commands_update`；新臂 (g) 从该 appSessionId 的驻留会话读回 `goal,swarm,quay:execute`，且该帧没有变成 stream_delta。
- provider.routes：→ tests 7 / pass 7 / fail 0。`GET /api/providers/agy/commands` 返回 `{success:true,data:{provider:'agy',commands:[…]}}`；`?sessionId=session-a` 只回 goal,swarm；不带 sessionId 时 goal 只出现一次（goal,swarm,browser）；未挂载 facet 的 claude 返回 HTTP 200 + `commands: []`。
- agy-read-facets：→ tests 17 / pass 17 / fail 0。HOME 沙箱的五个根给出恰好 `/document_deliverables`、`/quay:execute`、`/swarm`、`/user-skill`、`/workspace-skill`；任何返回项都不以 `$` 开头；插件项带 `pluginName=quay`、`scope=plugin`。
- slashCommandMatching（vitest）：2 tests passed。纯过滤臂 q→`/quay:execute`、s→`/swarm`、workspace→`$workspace-skill`、`quay:`→仅 `/quay:execute`；hook 臂把 ACP 裸名补成 `/goal`、`/swarm`，`/swarm` 与 skill 同名只留一条，type=`provider-command`。
- `grep -c "commandPrefix: '\$'" server/modules/providers/list/agy/agy-skills.provider.ts` → `0`。
- `grep -n available_commands_update`：`agy-acp-normalize.ts:95/107/256-262`（读取器出口）与 `agy-host-driver.provider.ts:537`（在 `active?.writer` 判断之前）。
- `npm run typecheck` → exit 0（tsc ×3）。
- 架构棘轮：`architecture-ratchet.test.ts` 6/6 通过。本任务需要把 agy-host-driver `863→894`、provider.routes `1186→1204` 上调，并新登记 interfaces.ts=`809`，已按 RECORDED CHANGE 写入 `architecture-ratchet.baseline.json`（该文件因此补进 Touches）。`server-import-cycle-budget.test.ts` 14/14 通过（目录 `sccs=[]`）。

### DoD：真实页面（运行中的真实 agy 进程）

- 环境：worktree 先 `npm run build:server`，再用 `scripts/isolated-instance.sh` 从本机 `~/.cloudcli/auth.db` 的备份副本起隔离 server（`127.0.0.1:3311`，residentRestore=false），另以 `SERVER_PORT=3311` 起 worktree 的 vite dev（`127.0.0.1:5273`，serve 本分支前端）。使用真实 HOME，因此 agy 就是本机已登录的 CLI。未用 `:3001` 是因为它服务 develop 的既有实例，看不到本分支代码。
- 新建 resident agy 会话（`POST /api/providers/sessions {provider:'agy'}` 返回 `lifecycleMode: resident`），在页面发送一轮真实 prompt；之后 `GET /api/providers/agy/commands` 返回 **25** 条真实 ACP 命令（goal, compact, schedule, browser, plan, grill-me, learn, agy-customizations, antigravity-guide, backend-module-standards, drivers, execute, …, swarm）。真实 agy 进程在 `session/new` 后发出该帧，页面经新路由读到。
- 页面读数（Playwright 驱动真实页面；脚本/报告在 `tmp/agy-slash-evidence/drive.mjs`、`report.json`，截图 `tmp/agy-slash-evidence/*.png`）：
  - 输入 `/`：菜单共 55 行且全部以 `/` 开头；含 `/goal`、`/browser`、`/plan`、11 条 `/quay:*` 插件技能，以及 ACP 公布的 `provider-command` 行。
  - `/q`：`/quay:drivers`、`/quay:execute` … 11 条 `/quay:*`（另有 ACP 的 `/quay-directive` 等无插件前缀行）。
  - `/s`：`/status`、`/swarm`、`/swarm_monitor`、`/swarm_narrator`、`/swarm_pane`、`/schedule`。
  - `/g`：`/generative_ui`、`/goal`、`/grill-me`；截图 `13-menu-g.png` 显示 `/goal`、`/grill-me` 带 `provider-command` 标签。
  - 选中 `/goal` 后输入框变为 `/goal `（`report.json` 的 `insertedValue`），页面未执行该命令（provider-command 走 skill 的插入路径）。
- 偏差（如实记录）：DoD 期望 12 条 `/quay:*`，实测 11 条。第 12 个目录 `~/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology` 存在，但其 `SKILL.md` front-matter 的 `description:` 含未加引号的 `:`（`(dual mandatory checks: …)`），js-yaml 报 `incomplete explicit mapping pair`，共享解析器按规范跳过该文件。这是本机插件文件内容问题（目录数 12、可解析 11），不是源集合遗漏；AC 的沙箱臂已证明一个合法插件 `SKILL.md` 会得到 `/quay:execute`。
- 另一偏差：真实模型轮次返回了账号配额提示（页面出现 `Individual quota reached`），该轮没有模型正文；但 `available_commands_update` 在 `session/new` 回包后、prompt 之前由真实 ACP server 发出，页面读到的正是它。A 臂判据只要求非空且含 `quay:` 形状名字，不把 25 写死。
- `scripts/scenarios/` 确认仍只有 `agy-thought-rows.json`、`agy-turn-row-parity.json`、`composer-draft-rewrite.json`，没有斜杠菜单场景，故未跑 `scripts/ui-scenario.mjs`。

### 续做轮：suite 唯一红的修复（2026-12-09）

fan-in 全量 suite 唯一红是 `src/modules/chat/tests/composerClearInput.test.tsx` 的 (g)「typing a slash must open the command menu」。真因不是 Esc 逻辑：该夹具整体 mock `@/shared/api`，早于 `api.providers.commands` 存在；`useSlashCommands.fetchCommands` 现在无条件 `await api.providers.commands(...)`，未声明的成员被调用即抛 TypeError，被 hook 的 catch 吞掉后把整张命令菜单清空。修法是在该夹具的 `providers` 里补 `commands: () => okJson({success:true,data:{commands:[]}})`，与真实 API 面一致（不是让产品代码容忍缺方法）。复跑 `composerClearInput.test.tsx` + `slashCommandMatching.test.ts` → 12/12 passed（其中 (g) 328ms）。

- 该轴仍暗,理由:本任务只接 provider 读取面与前端斜杠菜单,未改变模块分层,无 L_D/L_G 增量读数

## Touches

- server/modules/providers/list/agy/acp/agy-acp-normalize.ts
- server/modules/providers/list/agy/host/agy-resident-state.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/agy-skills.provider.ts
- server/modules/providers/list/agy/agy.provider.ts
- server/modules/providers/services/provider-commands.service.ts
- server/modules/providers/provider.routes.ts
- server/shared/types/interfaces.ts
- server/shared/types/provider-contract.ts
- src/shared/api/clientCore.ts
- src/modules/chat-composer/hooks/menus/useSlashCommands.ts
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/helpers/fake-agy-executable.ts
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/shared/tests/architecture-ratchet.baseline.json
- src/modules/chat-composer/tests/slashCommandMatching.test.ts
- src/modules/chat/tests/composerClearInput.test.tsx
- tasks/gap-agy-slash-commands-available-commands-not-surfaced.md

## Blocker

**2026-12-09T13:17:11.458Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - src/modules/chat/tests/composerClearInput.test.tsx: AssertionError [ERR_ASSERTION]: typing a slash must open the command menu [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=src/modules/chat/tests/composerClearInput.test.tsx,src/modules/chat/tests/composerClearInput.test.tsx changed=-]
- run_id：wk-prod-anchor
- session_id：c8a5ea2f-25d0-4a75-950e-d1571a838b9b
