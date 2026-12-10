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

- [ ] `CodebuddyProvider` 暴露 `readonly commands: IProviderCommands`，实现只读 `residentHostDriver.readAvailableCommands()`；类型检查通过，未挂 facet 的 provider 仍返回空数组。
- [ ] fake ACP 臂：fake 在 `session/new` 回包之后、任何 `session/prompt` 之前发 `available_commands_update`，含至少 `goal` 与 `compact` 两条带 description 的命令；`GET /api/providers/codebuddy/commands` 返回 `{success:true,data:{provider:'codebuddy',commands:[…]}}`，逐条 name/description 与帧一致。
- [ ] `?sessionId=<appSessionId>` 只返回该驻留会话的命令；不带 sessionId 时两个会话的同名命令只出现一次（union 去重），且不会把 `availableCommands:null` 的会话变成错误。
- [ ] 冷启动臂：没有任何驻留会话时 `GET /api/providers/codebuddy/commands` 返回 HTTP 200 + `commands:[]`，不 throw。
- [ ] 前端臂：`useSlashCommands` 的 `fetchCommands` 会合并 `api.providers.commands`；codebuddy 的裸名命令补 `/` 后出现在 `slashCommands`，type 为 `provider-command`；选中只插入输入框、不执行。扩展现有 `src/modules/chat-composer/tests/slashCommandMatching.test.ts` 或新增等价测试。
- [ ] `node scripts/list-script-tests.mjs` / `node --test scripts/ui-scenario.test.mjs` 不回归；`npm run typecheck` exit 0；`codebuddy-read-facets` / `provider.routes` / `codebuddy-contract` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：临时不挂 `commands` facet，AC2/AC3 必须红；恢复后全绿。

## DoD

真实 codebuddy 2.190.0 + 真实 app：打开一个 codebuddy resident 会话，在 composer 输入 `/`，菜单里必须出现 CodeBuddy 自己公布的命令（不是只有 6 条内建命令）；选中其中一条后输入框变成 `/name ` 且不执行。把 `GET /api/providers/codebuddy/commands` 的原始 JSON、菜单截图、选中后的输入框读数贴进 Evidence。仅单测绿、页面看不到命令不算达成。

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
