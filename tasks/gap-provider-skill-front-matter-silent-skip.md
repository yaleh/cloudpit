---
id: gap-provider-skill-front-matter-silent-skip
title: '插件 SKILL.md front-matter 含未加引号的 ": " 时被静默丢弃：12 条 /quay:* 只剩 11 条且日志里没有任何痕迹'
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

`~/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology/SKILL.md` 的 YAML front-matter 第 3 行 `description:` 未加引号，值里又含 `: `（`… mechanism (dual mandatory checks: mechanical Lighthouse threshold plus a fresh-context holistic verdict …`）。`js-yaml` 把它读成嵌套映射的开头，直接抛错，因此这个技能永远进不了 `/api/providers/agy/skills`，页面上 `/q` 只给出 11 条 `/quay:*` 而不是 12 条。缺陷已在上一个任务 `gap-agy-slash-commands-available-commands-not-surfaced` 的 Evidence 里被如实记录为「偏差」，但当时只记录、未修。

### 实测量（2026-12-09，本机，本次复核）

| 检查 | 读数 |
|---|---|
| 用生产同款选项（`gray-matter`，`engines.js/javascript/json` 关闭）直接解析该文件 | **抛错**：`incomplete explicit mapping pair; a key node is missed; or followed by a non-tabulated empty line at line 3, column 173: … mechanism (dual mandatory checks: mechanical Lighthouse threshol …` |
| 逐目录扫描 `~/.gemini/config/plugins/*/skills/*/SKILL.md` | 插件目录 1 个（quay），技能目录 **12**，解析成功 **11**，失败 **1**（仅 `quay-webui-bootstrap-methodology`） |
| `diff -q` 已装副本 vs 仓库源 | `/data/home/yale/work/quay/plugin/skills/quay-webui-bootstrap-methodology/SKILL.md` 与已装副本 **逐字节相同**（无差异输出） |
| quay 仓库 `plugin/skills` 目录数 | 15（另有 `cold-start`、`manager`、`routines` 未声明为可移植，`plugin/hosts.json#portableSkills` 只声明 12 个） |
| `plugin/scripts/agy-plugin-install.sh` | 以 `PORTABLE_NAMES` 从 `hosts.json` 取集合、`cp -RL` 解引用符号链接后安装；`--verify` 用 `agy plugin validate --strict`，**warning 即失败** |

### 真正的机制：不是崩溃，是静默跳过

解析链：

1. [server/shared/utils/providers/index.ts:364](file:///data/home/yale/work/claudecodeui/server/shared/utils/providers/index.ts#L364) `readProviderSkillMarkdownDefinitionFromContent` → 调 `parseFrontMatter`；
2. [server/shared/transcript/frontmatter.ts:16](file:///data/home/yale/work/claudecodeui/server/shared/transcript/frontmatter.ts#L16) 是 `parseFrontMatter` 的实现（`server/shared/frontmatter.ts` 只是 `export * from './transcript/frontmatter.js'`），包装 `gray-matter` 并关掉 js/json 引擎；
3. [server/modules/providers/shared/skills/skills.provider.ts:121-123](file:///data/home/yale/work/claudecodeui/server/modules/providers/shared/skills/skills.provider.ts#L121-L123) 的 `listSkills` 用一个**裸 `catch {}`** 包住整段解析，注释写着「A malformed or unreadable skill markdown file should not hide other valid skills.」——**一个字节的日志都不写**。

所以「跳过坏文件」这个策略本身没错，错在它完全不可观测：用户看到 11 条命令，没有任何途径知道第 12 条被丢掉、更不知道是被哪一行 YAML 丢掉的。上一个任务之所以要靠人工 `diff` 目录数与解析结果才能发现这条偏差，正是因为这里没有日志。这与仓库已有的告警惯例不一致，例如 `claude-sessions.provider.ts:213` 的 `console.warn('Error parsing agent file …')`、agy 侧的 `console.warn('[AgyProvider] Failed to load session …')`。

### 两处副本，必须一起改

已装副本在 `~/.gemini/config/plugins/quay/skills/`，源在 quay 仓库 `/data/home/yale/work/quay/plugin/skills/`（当前分支 `author`，`plugin.json` 版本 `0.33.0`）。只改已装副本会在下一次 `agy-plugin-install.sh` 安装时被覆盖回坏值；只改仓库源则本机页面在重新安装前仍然是 11 条。落地顺序是：先改仓库源 → 重装/同步 → 再复核已装副本解析通过。仓库源不在本仓库内，**不能**写进 Touches，实施时按下面 Touches 一节的说明把它当作伴随改动处理。

### 影响面（必须不回归的其它 `parseFrontMatter` 调用方）

`commands.routes.ts:191,572`（`.claude/commands` 读取）、`claude-skills.provider.ts:313`、`quay.module.ts:359`、`session-task-chain.service.ts:27`。本任务若选择让解析器「容忍未加引号且含 `: ` 的标量」，就必须同时证明这五处没有行为变化——它们的语义是「解析失败即视为无效输入」，不该因为容错而把本该拒绝的内容读成合法。因此**默认方案是修文件内容 + 加日志**，解析器容错只在有独立理由时才做，且必须在 AC 里给出同一批调用方的回归读数。

### 验收口径（防止把夹具当落地）

只在测试里放一个坏 YAML 样本、断言「跳过并返回其它技能」是「夹具」而不是「落地」：那条断言在**修改前**就已经成立（现在就是跳过）。可观测的落地判据必须是两件新事实：① 跳过时有一条 `console.warn`，含该技能路径与解析器原文错误；② 本机真实插件根下 12 个目录解析成功 12 个，且 `GET /api/providers/agy/skills` 真的返回 12 条 `/quay:*`。

<!-- dedup-ref -->2026-12-09 已检索：`grep -rln 'A malformed or unreadable skill\|gray-matter\|incomplete explicit mapping pair' tasks/*.md` 只命中上一个已完成任务 `gap-agy-slash-commands-available-commands-not-surfaced`（状态 `done`，其 Evidence 只记录偏差、未修该文件）；对本任务 Touches 的三个实现文件逐文件跑 `grep -lF <path> tasks/*.md | xargs grep -lE '^status: (todo|ready)$'`（`server/shared/transcript/frontmatter.ts`、`server/shared/utils/providers/index.ts`、`server/modules/providers/shared/skills/skills.provider.ts`）**全部为空**；Touches 中的实现文件没有任何开放任务共用，故单独立案。与上一个任务是「同一条现象链上的两段」但机制不同：那个任务负责把 ACP 命令与插件技能源接到页面上，本任务负责修掉接上之后仍然缺的那一条并让丢失可见，两者改动区域不重叠。

## AC

- [x] 两份 `SKILL.md` 的 `description:` 都已加引号：`head -4 /data/home/yale/work/quay/plugin/skills/quay-webui-bootstrap-methodology/SKILL.md | grep -c '^description: "'` 与对 `~/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology/SKILL.md` 的同一命令都输出 `1`，且 `diff -q` 两份文件无差异；同时 `grep -c ': ' <(sed -n '3p' <file>)` 仍能看到原文里的 `dual mandatory checks: ` 字样（说明只是加了引号，没有改写描述内容）。
- [x] 真实插件根的全量解析读数为 12/12：`node -e` 用生产同款选项（`gray-matter` + `engines:{js:false,json:false}`）遍历 `~/.gemini/config/plugins/*/skills/*/SKILL.md`，输出 `okCount=12 failCount=0`；同一脚本在**修复前**必须输出 `okCount=11 failCount=1` 并把失败文件路径打成一行（这一条要求把修复前后的两行读数都贴进 Evidence，用来证明判据真的翻转了）。
- [x] 跳过路径不再静默：`server/modules/providers/tests/agy-read-facets.test.ts` 新增一臂——HOME 沙箱的插件根下放两个技能目录，一个合法、一个 `description:` 未加引号且含 `: `；断言 ① `listSkills` 不抛错、返回的 command 只含合法那条；② 捕获 `console.warn`，其中至少一条同时含该坏文件的**绝对路径**与解析器原文中的 `incomplete explicit mapping pair`；③ 合法那条的 `scope`/`pluginName` 与既有臂一致。命令 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` exit 0，且既有五根臂（`/user-skill`、`/workspace-skill`、`/quay:execute`、`/swarm`、`/document_deliverables`）不回归。
- [x] `grep -n '} catch {' server/modules/providers/shared/skills/skills.provider.ts` 在 `listSkills` 范围内输出 `0`（即该处改为 `catch (error)` 并在 catch 体内 `console.warn`）；`sed -n '/async listSkills/,/^  }/p' server/modules/providers/shared/skills/skills.provider.ts | grep -c 'console.warn'` 输出 ≥ `1`。告警文案必须包含技能路径，禁止只打「跳过了一个文件」这类无定位信息的句子。
- [x] 实机读数（运行中的 `:3001`，非隔离实例）：`curl -s 'http://127.0.0.1:3001/api/providers/agy/skills' | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);const c=r.data.skills.map(x=>x.command).filter(x=>x.startsWith('/quay:'));console.log('quayCommands='+c.length);console.log(c.join(' '))})"` 输出 `quayCommands=12`，列表含 `/quay:quay-webui-bootstrap-methodology` 或该技能名对应的 `/quay:*` 条目（实现时以技能 `name` 实读为准，不预先写死）。
- [x] 其它 `parseFrontMatter` 调用方不回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/commands/tests/commands.test.ts` 与 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/skills.test.ts` 均 exit 0（前者覆盖 `.claude/commands` 读取，后者覆盖 claude 侧技能源）；若实施中改动了 `server/shared/utils/providers/index.ts` 的容错语义，额外给出 `server/modules/quay/tests/session-task-chain.test.ts` 的读数。
- [x] `npm run typecheck` exit 0；若改动触及 `src/` 前端则另加 `npx vitest run src/modules/chat-composer/tests/slashCommandMatching.test.ts` exit 0（纯后端改动时此条写明「未触及 src/，不适用」）。

## DoD

真实落地，不是夹具：本机（`HOME=/home/yale`，真实 `~/.gemini/config/plugins`）修好两份 `SKILL.md` 并完成重装之后，运行中的页面在 agy 会话里输入 `/q` 必须出现 **12** 条 `/quay:*`（含此前缺失的 `quay-webui-bootstrap-methodology` 对应条目），而不是 11 条；同时把页面截图存到 **`docs/evidence/`**（不要存 `tmp/`）并在 Evidence 里贴出来。

`tmp/` 是 `.gitignore:111` 忽略目录，上一个任务把 `tmp/agy-slash-evidence/report.json` 与 `*.png` 留在那里，结果被清理后 Evidence 里的引用全部失效——本任务不得重复：所有截图与脚本要么放 `docs/evidence/`（提交进仓库），要么把关键读数以文本形式写进 Evidence 并明确标注「载荷未入库，仅文本读数」。

`scripts/scenarios/` 目前仍只有 `agy-thought-rows.json`、`agy-turn-row-parity.json`、`composer-draft-rewrite.json`，没有斜杠菜单场景；落地时若仍不存在，就在 Evidence 里写明「未跑 `scripts/ui-scenario.mjs`，原因是没有对应场景」，不要假称跑过。若顺手补了场景（本任务不强制），则同时贴 JSON 报告与检查点截图。

插件侧改动的落地顺序必须写进 Evidence：先改 quay 仓库源 `/data/home/yale/work/quay/plugin/skills/quay-webui-bootstrap-methodology/SKILL.md`，再执行 `plugin/scripts/agy-plugin-install.sh`（可先 `--dry-run`、后 `--verify`）同步到 `~/.gemini/config/plugins/quay`，最后复核两份文件 `diff -q` 无差异且解析 12/12。只改已装副本不算完成——下一次安装会把它覆盖回坏值。

若实施中决定让解析器对「未加引号的 `: ` 标量」容错（可选，非默认），必须额外证明：`commands.routes.ts`、`claude-skills.provider.ts`、`quay.module.ts`、`session-task-chain.service.ts` 四处对**确实非法**的 front-matter 仍然按失败处理（给出各自的回归读数），并说明为什么容错优于「修文件 + 告警」。默认方案是后者。

## Evidence

实现提交：`eb0b64c9d`（providers 告警 + 测试臂 + 两张截图）；quay 仓库源提交 `7ef022990`（`/data/home/yale/work/quay`，分支 `author`，仅该 `SKILL.md` 一行）。

### AC 逐条读数（2026-12-09，本 worktree / 本机）

- AC1（加引号）：`head -4 <file> | grep -c '^description: "'` 对 quay 源与已装副本均输出 `1`；`diff -q <源> <已装副本>` 无输出（逐字节相同）；`sed -n '3p' <已装副本> | grep -c ': '` 输出 `1`（`dual mandatory checks: ` 原文仍在，仅加了引号）。
- AC2（12/12 解析）：生产同款选项（`gray-matter` + `engines:{js/javascript/json:false}` 等价的 no-op）遍历 `~/.gemini/config/plugins/*/skills/*/SKILL.md`：
  - 修复前：`okCount=11 failCount=1`，失败行 `FAIL /home/yale/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology/SKILL.md :: incomplete explicit mapping pair; a key node is missed; or followed by a non-tabulated empty line at line 3, column 173:`
  - 修复后：`okCount=12 failCount=0`
- AC3（测试臂）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-read-facets.test.ts` → tests 18 / pass 18 / fail 0。新增臂「a malformed skill front matter is skipped with a located warning, never silently」：只返回 `/quay:execute`；捕获的 `console.warn` 同时含坏文件绝对路径与 `incomplete explicit mapping pair`；合法项保持 `scope=plugin`、`pluginName=quay`。既有五根臂在同一 18-pass 轮中不回归。
- AC4（不再裸 catch）：`sed -n '/async listSkills/,/^  }/p' server/modules/providers/shared/skills/skills.provider.ts | grep -c '} catch {'` → `0`；同一切片 `grep -c 'console.warn'` → `1`；告警首参为 `[SkillsProvider] Skipping malformed skill markdown <绝对路径>:`，第二参为解析器原文错误。
- AC5（运行中的 :3001）：带本机 JWT 的 `GET http://127.0.0.1:3001/api/providers/agy/skills` → `quayCommands=12`，列表含 `/quay:quay-webui-bootstrap-methodology`（完整 12 条：drivers, execute, extension-point-refactor, init, loop-driver, quay-directive, quay-file-task, quay-native-methodology, quay-recover-dispatch, quay-task-operator, quay-task-to-plan, quay-webui-bootstrap-methodology）。
- AC6（其它调用方）：`commands.test.ts` → tests 16 / pass 16 / fail 0；`skills.test.ts` → tests 11 / pass 11 / fail 0。未改动 `server/shared/utils/providers/index.ts` 的容错语义，故 `session-task-chain` 读数不适用。
- AC7（typecheck）：`npm run typecheck` → exit 0（tsc ×3）。未触及 `src/`，`slashCommandMatching.test.ts` 不适用。

### DoD：真实页面（运行中的真实 :3001、真实 HOME）

- 落地顺序：先改 quay 源 `plugin/skills/quay-webui-bootstrap-methodology/SKILL.md` → `bash plugin/scripts/agy-plugin-install.sh --dry-run`（PASS，声明/携带 12/12）→ `bash plugin/scripts/agy-plugin-install.sh`（PASS：`agy plugin validate --strict` 通过、安装 12 skills、user-level MCP 已注册）→ `diff -q` 源与已装副本无差异、生产选项解析 12/12。只改已装副本不算完成的限制已避免。
- 页面驱动：Playwright 打开 `http://127.0.0.1:3001/`（真实实例，HOME=/home/yale ⇒ 真实 `~/.gemini/config/plugins`），`PATCH /api/user/preferences {selectedProvider:'agy'}` 返回 200，选中 `quay` 项目并新建会话，在 composer 输入 `/q`。菜单读数：选项总数 19，其中 `/quay:*` **12** 条，含 `/quay:quay-webui-bootstrap-methodology`；再输入 `/quay:quay-w` 精确过滤只剩该条。
- 截图（已提交）：
  - `docs/evidence/gap-provider-skill-front-matter-silent-skip-slash-menu.png`：`/q` 菜单，SKILLS 组计数 14（12 插件 + 2 repo 技能），可见 `/quay:drivers`、`/quay:execute`、`/quay:extension-point-refactor` 等。
  - `docs/evidence/gap-provider-skill-front-matter-silent-skip-bootstrap-skill.png`：`/quay:quay-w` 精确显示 `/quay:quay-webui-bootstrap-methodology`（此前被静默丢弃的那一条）。
- 驱动脚本本身在一次性目录 `/tmp/slash-evidence-353744/` 运行、未入库；上述读数可由已提交截图与仓库代码路径复核。
- 未跑 `scripts/ui-scenario.mjs`：`scripts/scenarios/` 仍只有 `agy-thought-rows.json`、`agy-turn-row-parity.json`、`composer-draft-rewrite.json`，没有斜杠菜单场景。
- 非本仓库伴随改动：quay 源提交 `7ef022990`，已装副本由 `agy-plugin-install.sh` 同步；按任务正文要求不登记为 Touches。

- 该轴仍暗,理由:本任务只改 SKILL.md 文本与 listSkills 的告警，未改变模块分层，无 L_D/L_G 增量读数

## Touches

- server/modules/providers/shared/skills/skills.provider.ts
- server/shared/utils/providers/index.ts
- server/shared/transcript/frontmatter.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- docs/evidence/gap-provider-skill-front-matter-silent-skip-slash-menu.png
- docs/evidence/gap-provider-skill-front-matter-silent-skip-bootstrap-skill.png
- tasks/gap-provider-skill-front-matter-silent-skip.md

Touches 只用本仓库相对路径。另外三处不在本仓库、无法登记为 Touches，实施时按伴随改动处理：

1. `/home/yale/.gemini/config/plugins/quay/skills/quay-webui-bootstrap-methodology/SKILL.md`（已装副本，需在重装后复核）；
2. `/data/home/yale/work/quay/plugin/skills/quay-webui-bootstrap-methodology/SKILL.md`（quay 仓库源，分支 `author`，对应 12 个可移植技能之一）；
3. `plugin/scripts/agy-plugin-install.sh`（安装/校验入口，只调用不修改；除非需要调整 `--strict` 对引号的判定，那属于 quay 仓库的独立改动，不在本任务范围）。

若实施者无法访问 quay 仓库，则必须交付的替代路径是：修已装副本 + 在 Evidence 里明确写出「quay 仓库源未同步，重新安装会回退」这一未完成项，不得把只改已装副本记作完成。
