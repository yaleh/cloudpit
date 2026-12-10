---
id: codebuddy-skills-plugin-roots-and-mcp-scopes
title: codebuddy 技能插件根与 MCP project/local scope 读取面
status: needs-human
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

- [x] 技能 fixture 臂：临时 HOME 放一个 enabled plugin 的 `skills/<name>/SKILL.md`、一个 disabled plugin 的同形文件、一个 malformed `SKILL.md`；`listSkills()` 恰返回 enabled 那个，`command` 为 `/name`（不以 `$` 开头），带 `pluginName`/`scope='plugin'`；disabled 不出现；malformed 被跳过且日志里出现该文件路径和解析错误（不得裸 `catch {}`）。
- [x] 真实 home 只读臂：对本机 `~/.codebuddy/plugins/marketplaces` 跑一次只读 `listSkills()`，记录返回条数与至少一个 plugin 名；如果真实 CLI 的启用清单表明某 marketplace 未启用，测试必须能排除它，而不是把 80 个目录全算进去。
- [x] MCP project scope 臂：`listServers('project', workspace)` 读 `<workspace>/.mcp.json`；`upsertServer`/`removeServer` 只改该文件的 `mcpServers`，保留其他键；写入体保留非标准 `print:true`。
- [x] MCP local scope 臂：`listServers('local', workspace)` 读 `~/.codebuddy.json` 的 `projects.<abs cwd>.mcpServers`；写回同一位置，不破坏其他 project 条目；`disabledMcpServers` 原样保留。
- [x] 合并/路由臂：`GET /api/providers/codebuddy/mcp/servers` 返回 user+project+local 合并结果，同名 server 的 scope 不丢；upsert/remove 带 scope 时只影响该 scope；user-only 旧测试不回归。
- [x] `npm run typecheck` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/codebuddy-skills-plugin-roots.test.ts server/modules/providers/tests/codebuddy-mcp-scopes.test.ts server/modules/providers/tests/codebuddy-read-facets.test.ts` exit 0；`provider.routes` / `architecture-ratchet` / `server-import-cycle-budget` 全绿。
- [x] 负控制：临时移除 plugin 根，技能 AC 必须红；移除 project/local scope，MCP AC 必须红；恢复后全绿。

## Evidence

- AC1 fixture: `codebuddy-skills-plugin-roots.test.ts` — temp HOME with enabled/disabled installed records + malformed `SKILL.md`; enabled-only result `alpha` with `command=/alpha`, `scope=plugin`, `pluginName=enabled-plugin`; the skip log names the malformed path and `unexpected end of the stream within a flow collection`.
- AC2 real home (read-only): `real-home plugin skills: returned=0 enabled=0 installed=0 catalogSkillsPlugins=80 sampleCatalogPlugin=a-share-analysis@cb_teams_marketplace`. `codebuddy plugin list --json` → `[]`; `~/.codebuddy/plugins/installed_plugins.json` does not exist. The 80 catalog skill directories are excluded because no plugin is enabled — they are not counted.
- AC3/AC4: `codebuddy-mcp-scopes.test.ts` 2/2 — project `<workspace>/.mcp.json` and local `~/.codebuddy.json#projects.<abs cwd>` read/write; sibling keys, other projects and `disabledMcpServers` preserved; `print:true` retained.
- AC5: `provider.routes.test.ts` codebuddy case passes — the same name `shared` appears in user/project/local with three distinct scopes; project upsert/remove touches only the project file; updated user-scope case in `codebuddy-read-facets.test.ts` still passes.
- AC6: `npm run typecheck` exit 0. AC test command 17/17 pass. `provider.routes.test.ts` 10/10. `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` 20/20. `quay-test-script.test.ts` AC7 duration-baseline check 20/20 after the two new rows were added.
- AC7 negative controls: forcing `listPluginSkillSources()` to return `[]` reddened the skills fixture arm (1 fail); setting codebuddy `supportedScopes` to `['user']` reddened both MCP scope arms (2 fail); restoring the implementation returned 4/4 green.
- Real CLI parity (read-only): in a temp project containing `.mcp.json`, `codebuddy mcp list` printed `dod-probe: Needs approval` beside the user servers; with a temporary `~/.codebuddy.json` holding `projects.<cwd>.mcpServers`, it printed `local-dod-probe …` and left the file unchanged; the temporary file was removed afterwards.
- Sibling pin (2026-12-11 fan-in round): `server/modules/providers/tests/mcp.test.ts` global-adder case updated — codebuddy now accepts the project scope (`<workspace>/.mcp.json`), so a project-scope HTTP add creates on 5 of 7 providers (agy/dsh still reject it, honestly); the file passes 5/5 after merging develop `0fe74b83d`, and the scoped provider + ratchet set runs 52/52 with `npm run typecheck` exit 0.
- ADR-007 dark-axis: L_D reading is recorded below.
- L_D phase-declare `--ld-reading` over `git diff --numstat 1c9e515e6..HEAD`: docLines=0 codeLines=864 ratio=0.000 verdict=PASS
- DoD not-evaluated legs (truthful record, not claimed as done): the skills DoD needs a real enabled marketplace plugin and an interactive `/` menu; this machine has no installed plugin (`codebuddy plugin list --json` = `[]`) and no `installed_plugins.json`, so nothing can be enabled for a real run — the CLI's enablement/discovery rule (installed registry + `enabledPlugins`; manifest paths + `skills/`) is recorded instead. The MCP DoD's app-page screenshot/upsert-via-UI leg needs an interactive app session; only the CLI read parity above was captured.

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
- server/modules/providers/tests/mcp.test.ts
- server/modules/providers/tests/provider.routes.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-10T19:30:28.391Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging scripts/suite-duration-baseline.tsv
CONFLICT (content): Merge conflict in scripts/suite-duration-baseline.tsv
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：bf72984f-bded-44fc-9458-937182f4d7d4

## Needs-Human

**执行 2026-12-10T19:30:50.483Z — 连续修满重试上限仍不合格（标 needs-human）**

- 阻碍原因：worker-driver 连续 3 次 exited-not-landed 未落地（重试上限）
- 失败步/判词：step=merge-develop: Auto-merging scripts/suite-duration-baseline.tsv
CONFLICT (content): Merge conflict in scripts/suite-duration-baseline.tsv
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：bf72984f-bded-44fc-9458-937182f4d7d4
- fan-in 日志：/data/home/yale/work/claudecodeui/.quay/fan-in-codebuddy-skills-plugin-roots-and-mcp-scopes-wk-prod-anchor.log
