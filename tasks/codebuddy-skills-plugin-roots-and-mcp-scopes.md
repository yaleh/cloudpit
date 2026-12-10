---
id: codebuddy-skills-plugin-roots-and-mcp-scopes
title: codebuddy 技能插件根与 MCP project/local scope 读取面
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

两个读面缺口（2026-12-10 本机实测）：

1. **技能源太窄**：`CodebuddySkillsProvider` 只扫 `<workspace>/.codebuddy/skills` 与 `~/.codebuddy/skills`（`server/modules/providers/list/codebuddy/codebuddy-skills.provider.ts:23-40`）；本机 `~/.codebuddy/plugins/marketplaces/` 下有 80 个 `skills` 目录、33 个 `SKILL.md`，当前一个都没有暴露。与 agy 的 `gap-agy-slash-commands-available-commands-not-surfaced` B 臂同型，但 codebuddy 的插件根布局不同，必须实测 CLI 实际加载哪些 plugin（`plugins/marketplaces/<marketplace>/plugins/<plugin>/skills`、`external_plugins/<plugin>/skills`），不能凭目录存在就全量暴露；已被禁用/未启用的 plugin 不能算。
2. **MCP 只挂 user scope**：`CodebuddyMcpProvider` 的构造是 `super('codebuddy', ['user'], …)`（`server/modules/providers/list/codebuddy/codebuddy-mcp.provider.ts:66`），只读写 `~/.codebuddy/.mcp.json`。proposal §5 已实测 project（`<cwd>/.mcp.json`）与 local（`~/.codebuddy.json#projects.<cwd>.mcpServers`）两个 scope；UI 看不到、也不能管理 CLI 实际会加载的 project/local server。

本任务把这两个读面补到“与 CLI 实际发现一致”，并把启用/命名空间/去重规则写进测试。技能部分若真实 CLI 并不加载某类 plugin，必须如实记录 not-evaluated，不得把目录扫描等同于 CLI 能力。

<!-- dedup-ref -->
- 与 `codebuddy-provider-m1-read-facets`（done）不同：M1 只挂 user MCP 与两个技能根；本条扩源集合并补 project/local scope。
- 与 `gap-agy-slash-commands-available-commands-not-surfaced`（done）同型但不同 provider；agy 的插件根是 `~/.gemini/config/plugins/*/skills`，codebuddy 是 `~/.codebuddy/plugins/marketplaces/...`，不能照抄路径。
- 与 `codebuddy-commands-facet` 不同：那条是 ACP 公布的斜杠命令；本条是磁盘技能与 MCP 配置。

## AC

- [ ] 技能 fixture 臂：临时 HOME 放一个 enabled plugin 的 `skills/<name>/SKILL.md`、一个 disabled plugin 的同形文件、一个 malformed `SKILL.md`；`listSkills()` 恰返回 enabled 那个，`command` 为 `/name`（不以 `$` 开头），带 `pluginName`/`scope='plugin'`；disabled 不出现；malformed 被跳过且日志里出现该文件路径和解析错误（不得裸 `catch {}`）。
- [ ] 真实 home 只读臂：对本机 `~/.codebuddy/plugins/marketplaces` 跑一次只读 `listSkills()`，记录返回条数与至少一个 plugin 名；如果真实 CLI 的启用清单表明某 marketplace 未启用，测试必须能排除它，而不是把 80 个目录全算进去。
- [ ] MCP project scope 臂：`listServers('project', workspace)` 读 `<workspace>/.mcp.json`；`upsertServer`/`removeServer` 只改该文件的 `mcpServers`，保留其他键；写入体保留非标准 `print:true`。
- [ ] MCP local scope 臂：`listServers('local', workspace)` 读 `~/.codebuddy.json` 的 `projects.<abs cwd>.mcpServers`；写回同一位置，不破坏其他 project 条目；`disabledMcpServers` 原样保留。
- [ ] 合并/路由臂：`GET /api/providers/codebuddy/mcp/servers` 返回 user+project+local 合并结果，同名 server 的 scope 不丢；upsert/remove 带 scope 时只影响该 scope；user-only 旧测试不回归。
- [ ] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-skills-plugin-roots.test.ts server/modules/providers/tests/codebuddy-mcp-scopes.test.ts server/modules/providers/tests/codebuddy-read-facets.test.ts` exit 0；`provider.routes` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [ ] 负控制：临时移除 plugin 根，技能 AC 必须红；移除 project/local scope，MCP AC 必须红；恢复后全绿。

## DoD

真实 codebuddy + 真实 app：

- 技能：在本机启用一个带技能的市场插件，打开 codebuddy 会话的 `/` 菜单，能看到该技能并被插入（不是只看到内建命令）。如果实测 CLI 根本不加载该插件技能，记录 CLI 的启用/发现规则并保持技能部分 not-evaluated，不得声称已支持。
- MCP：在项目根写一个 `.mcp.json` server，启动/刷新 codebuddy 会话，页面 MCP 列表能看到它，且 `codebuddy mcp list` 的读数与页面一致；用页面 upsert/remove 后文件内容正确。把文件前后内容、`codebuddy mcp list` 输出、页面截图贴进 Evidence。

## Touches

- tasks/codebuddy-skills-plugin-roots-and-mcp-scopes.md (self)
- server/modules/providers/list/codebuddy/codebuddy-skills.provider.ts
- server/modules/providers/list/codebuddy/codebuddy-mcp.provider.ts
- server/modules/providers/list/codebuddy/codebuddy.provider.ts
- server/modules/providers/shared/skills/skills.provider.ts
- server/modules/providers/shared/mcp/mcp.provider.ts
- server/modules/providers/tests/codebuddy-skills-plugin-roots.test.ts (new)
- server/modules/providers/tests/codebuddy-mcp-scopes.test.ts (new)
- server/modules/providers/tests/codebuddy-read-facets.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv
