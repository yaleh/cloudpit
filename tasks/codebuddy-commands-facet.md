---
id: codebuddy-commands-facet
title: codebuddy 斜杠命令接出：mount IProviderCommands over ACP available_commands_update
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on: []
---
## Proposal

现状：CodeBuddy ACP 在 `session/new` 之后会发 `available_commands_update`；归一化器已经能读出 `{name, description}`（`server/modules/providers/list/codebuddy/acp/codebuddy-acp-normalize.ts:163-189`），host driver 也已经在无回合时把它存进 `session.availableCommands`（`server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:377-383`）。但 `CodebuddyProvider` 没有 `commands` facet，所以 `GET /api/providers/codebuddy/commands` 永远走 `providerCommandsService` 的空数组分支（`server/modules/providers/services/provider-commands.service.ts`），composer 的 `/` 菜单看不到 CodeBuddy 自己公布的命令。

这与 agy 的 `gap-agy-slash-commands-available-commands-not-surfaced` 是同型缺口，但 codebuddy 的 reader/storage 已经存在，只差最后一跳。本任务只做这一跳，不重写 reader，也不把 MCP tools 塞进 `/` 菜单（MCP tools 是模型调用的，不是用户斜杠命令；该会话此前的结论已复核正确）。

实现：照 `agy.provider.ts:119-124` 在 `CodebuddyProvider` 挂 `IProviderCommands`，在 `codebuddy-host-session-state.ts` 加一个 union/去重 helper（可按 sessionId 过滤；不带 sessionId 返回所有驻留会话的并集）。命令是 `provider-command` 类型，前端选中时只插入输入框、不执行；现有 `useSlashCommands` 已支持。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m1-read-facets`（done）不同：M1 挂了 auth/models/mcp/skills/sessions/synchronizer，没有 commands；本条补 commands facet。
- 与 `gap-agy-slash-commands-available-commands-not-surfaced`（done）同机制但不同 provider；agy 的 reader 曾是丢弃点，codebuddy 的 reader 已存在，只缺 facet/路由消费。
- 与 `codebuddy-permission-always-allow` / `codebuddy-image-prompt-blocks` 无 Touches 交集。

## AC

- [x] `CodebuddyProvider` 暴露 `readonly commands: IProviderCommands`，实现只读 `residentHostDriver.readAvailableCommands()`；类型检查通过，未挂 facet 的 provider 仍返回空数组。
- [x] fake ACP 臂：fake 在 `session/new` 回包之后、任何 `session/prompt` 之前发 `available_commands_update`，含至少 `goal` 与 `compact` 两条带 description 的命令；`GET /api/providers/codebuddy/commands` 返回 `{success:true,data:{provider:'codebuddy',commands:[…]}}`，逐条 name/description 与帧一致。
- [x] `?sessionId=<appSessionId>` 只返回该驻留会话的命令；不带 sessionId 时两个会话的同名命令只出现一次（union 去重），且不会把 `availableCommands:null` 的会话变成错误。
- [x] 冷启动臂：没有任何驻留会话时 `GET /api/providers/codebuddy/commands` 返回 HTTP 200 + `commands:[]`，不 throw。
- [x] 前端臂：`useSlashCommands` 的 `fetchCommands` 会合并 `api.providers.commands`；codebuddy 的裸名命令补 `/` 后出现在 `slashCommands`，type 为 `provider-command`；选中只插入输入框、不执行。扩展现有 `src/modules/chat-composer/tests/slashCommandMatching.test.ts` 或新增等价测试。
- [x] `node scripts/list-script-tests.mjs` / `node --test scripts/ui-scenario.test.mjs` 不回归；`npm run typecheck` exit 0；`codebuddy-read-facets` / `provider.routes` / `codebuddy-contract` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：临时不挂 `commands` facet，AC2/AC3 必须红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0 + 真实 app：打开一个 codebuddy resident 会话，在 composer 输入 `/`，菜单里必须出现 CodeBuddy 自己公布的命令（不是只有 6 条内建命令）；选中其中一条后输入框变成 `/name ` 且不执行。把 `GET /api/providers/codebuddy/commands` 的原始 JSON、菜单截图、选中后的输入框读数贴进 Evidence。仅单测绿、页面看不到命令不算达成。

## Evidence

实现提交 `5f3d905f2`，合并 develop 后 HEAD `7a42a066d`（捕获证据时的树；最终退出前再合并的 develop 提交只含无关任务文件/模块改动，`npm run typecheck` 与下列判据在再次合并后复跑仍全绿）。

### AC 逐条读数

- AC1：`codebuddy-read-facets` registry 用例新增 `assert.ok(provider.commands)` 通过；`npm run typecheck` 三次 tsc 全部 exit 0；`provider.routes` 的 claude（无 facet）臂实测 200 + `commands:[]`。
- AC2：`server/modules/providers/tests/codebuddy-commands-facet.test.ts` 的 fake ACP 臂通过：fake 在 `session/new` 回包后、prompt 前发帧，路由返回 5 行，逐条 name/description 与帧一致（`background,branch,clear,compact,goal`；fake fixture 新增 `goal`）。
- AC3：`?sessionId=codebuddy-commands-a` 返回该会话 5 行；无 sessionId 时两个驻留会话的同名命令只出现一次（5 行，distinct==length）；第三个只有绑定、未收到帧的会话 `availableCommands=null`，`?sessionId=…pending` 返回 200 + `[]`，union 不受影响。
- AC4：未绑定任何会话时路由 200 + `commands:[]`（同文件独立用例）。
- AC5：`npx vitest run src/modules/chat-composer/tests/slashCommandMatching.test.ts` 3 passed；新增 codebuddy 臂断言 `/goal`/`/compact` 为 `provider-command`，`handleCommandSelect` 后 `setInput('/goal ')` 且 `onExecuteCommand` 未被调用。
- AC6：`node scripts/list-script-tests.mjs` exit 0；`node --test scripts/ui-scenario.test.mjs` 5 pass；`npm run typecheck` exit 0；post-merge 复跑：codebuddy-read-facets + provider.routes + codebuddy-commands-facet 25 pass，codebuddy-contract + architecture-ratchet + server-import-cycle-budget 47 pass，`quay-test-script`（含 AC7 基线覆盖）20 pass（新增基线行 `3300  server/modules/providers/tests/codebuddy-commands-facet.test.ts`）。
- AC7（负控制）：临时删除 `CodebuddyProvider.commands` 后运行该测试，fake ACP 臂红（`actual: []` vs 帧 5 行，`pass 2 / fail 1`）；恢复 facet 后 `pass 3 / fail 0`。

### DoD 真实 codebuddy + 真实 app

- 环境：真实 `codebuddy` 2.190.0（`/home/yale/.nvm/versions/node/v24.21.0/bin/codebuddy`）；本工作树构建（`health.buildSha == worktreeHead == 7a42a066d`）；隔离实例私有 HOME（凭据从真实 profile 复制，真实 HOME 未改；`residentRestore.enabled=false`）。
- 打开一个 codebuddy resident 会话并完成一次真实回合（`Reply with exactly: CB_CMD_FACET_e14bd73f`，助手回复可见）。直接读取路由（RL 与 sessionId 省略）：HTTP 200，`commands` 共 52 条，原始 JSON 见下。
- 重新打开该仍驻留的会话（页面 mount 时才拉取命令列表；首次 mount 早于 `session/new`，读到空数组，这是 `useSlashCommands` 现有刷新时机、不在本任务 Touches 内）后，浏览器自身请求 `/api/providers/codebuddy/commands` 返回 200 + 52 条，含 `goal`/`compact`。
- 输入 `/` 后菜单 57 行（6 条内建 + 前端 skill/自定义 + 52 条 provider），滚动到 provider 组可见 `/goal  provider-command`、`/compact  provider-command` 等。截图：
  - `tmp/codebuddy-commands-facet-dod/run-1796921174347/02-slash-menu.png`（菜单滚动到 provider 行）
  - `tmp/codebuddy-commands-facet-dod/run-1796921174347/02b-slash-menu-goal.png`（`/goal` 行与 `provider-command` 徽标）
- 选中 `/goal` 后输入框读数：`inputAfterSelect="/goal "`，2s 后 `inputStillAfterWait="/goal "`，URL 不变、活动栏不为 `in-turn`、菜单已关闭（`executedTurn=false`，只插入不执行）。截图：`tmp/codebuddy-commands-facet-dod/run-1796921174347/03-inserted.png`。
- 原始 JSON（`GET /api/providers/codebuddy/commands`，HTTP 200）：

```
{"success":true,"data":{"provider":"codebuddy","commands":[{"name":"background","description":"Move this conversation to a background session and open the agent list"},{"name":"bg","description":"Move this conversation to a background session (alias for /background)"},{"name":"branch","description":"Branch off the current conversation from here"},{"name":"btw","description":"Open a side conversation without interrupting the main Agent work"},{"name":"clear","description":"Clear the terminal and start a fresh conversation (previous chats remain accessible via /resume)"},{"name":"new","description":"Start a fresh conversation without clearing the terminal (previous chats remain accessible via /resume)"},{"name":"autocompact","description":"Set the auto-compact window size. Use \"auto\" to follow the model window, or a token count (e.g. 400k, 1m, 400000)"},{"name":"context","description":"Calculate and display context token distribution"},{"name":"context-window","description":"View or set the context window budget up to the model remote limit (e.g. 400k, 600k, 1m, max, default)"},{"name":"cost","description":"Show how much the current session has cost and how long it has run"},{"name":"doctor","description":"Diagnose and verify your CodeBuddy installation and settings"},{"name":"feedback","description":"Open the issue feedback page to report bugs or suggest features"},{"name":"fork","description":"Branch off the current conversation from here (alias for /branch)"},{"name":"fork-bg","description":"Copy this conversation into a new background session and keep working here"},{"name":"gateway","description":"Manage the remote control gateway. Subcommands: \"status\" to show current status, \"stop\" to stop the gateway, \"token\" to regenerate access token, \"tunnel\" to start with tunnel"},{"name":"goal","description":"Keep working until a condition is met. Use \"/goal clear\" to stop early. Example: /goal all tests pass"},{"name":"remote-control","description":"Manage remote control long connection clients (start, stop, status, list)"},{"name":"keybindings","description":"Open keybindings configuration"},{"name":"login","description":"Switch Tencent Cloud CodeBuddy accounts"},{"name":"logout","description":"Sign out from your CodeBuddy account"},{"name":"model:lite","description":"Set or list the lite (fast/cheap) scenario model used by Explore and other lightweight sub-tasks"},{"name":"model:reasoning","description":"Set or list the reasoning (enhanced) scenario model used for complex analysis"},{"name":"multitask","description":"Toggle Multitask overlay. Not available in Minimal. On: coordinate background workers. Run again to leave."},{"name":"delegate","description":"Toggle Delegate overlay. On: the coordinator only dispatches workers; permission mode is unchanged. Turns Multitask off. Run again to leave."},{"name":"agent-mode","description":"Deprecated alias for /tool-mode. Use /tool-mode instead."},{"name":"plan","description":"Preview the current plan file content"},{"name":"pr-comments","description":"Get comments from a GitHub pull request"},{"name":"release-notes","description":"View release notes"},{"name":"review","description":"Review a pull request"},{"name":"skills","description":"List available skills"},{"name":"web","description":"Open the Web UI in your browser"},{"name":"todos","description":"Display the current session's todo list"},{"name":"reload-plugins","description":"Reload all plugins, skills, agents, hooks, and MCP/LSP servers without restarting"},{"name":"plugin-validate","description":"Validate a plugin directory structure and manifest"},{"name":"workflows","description":"List running and saved Dynamic Workflows"},{"name":"effort","description":"Set the model effort level (low, medium, high, xhigh, max, ultracode)"},{"name":"deep-research","description":"[dynamic workflow] Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report."},{"name":"simplify","description":"Clean up the changed code without changing behavior — reuse, simplification, efficiency, and altitude cleanups"},{"name":"code-review","description":"Review the current diff for correctness bugs and quality cleanups. Pass --fix to apply findings, --comment to post as PR comments"},{"name":"verify","description":"Verify code changes work as expected by running the app and tests"},{"name":"copy","description":"Copy the last response to clipboard"},{"name":"debug","description":"Enable debug logging and help diagnose session issues"},{"name":"tool-mode","description":"View or switch the tool mode while the session is idle. Does not change the agent, model, or permissions."},{"name":"init","description":"init is analyzing your codebase…"},{"name":"compact","description":"Clear conversation history but keep a summary in context. Optional: /compact [instructions for summarization]"},{"name":"_compact","description":"Clear conversation history but keep a summary in context. Optional: /compact [instructions for summarization]"},{"name":"statusline","description":"Set up Codebuddy Code's status line UI"},{"name":"security-review","description":"Complete a security review of the pending changes on the current branch"},{"name":"commit","description":"Create a git commit"},{"name":"commit-push-pr","description":"Commit, push, and open a PR"},{"name":"insights","description":"Generate AI-powered insights about your CodeBuddy Code usage patterns and activity"},{"name":"loop","description":"Run a prompt or slash command repeatedly at a fixed interval (e.g. /loop 5m /foo; default 10m)"}]}}
```

## ADR-007 暗轴记录

- L_G real-app: advertised_commands=52 menu_provider_command_rows=2 executed_turns=0

## Touches

- tasks/codebuddy-commands-facet.md (self)
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-session-state.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/services/provider-commands.service.ts
- server/modules/providers/tests/codebuddy-commands-facet.test.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- src/modules/chat-composer/tests/slashCommandMatching.test.ts
- scripts/suite-duration-baseline.tsv