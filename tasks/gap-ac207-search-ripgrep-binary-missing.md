---
id: gap-ac207-search-ripgrep-binary-missing
title: AC-207 侧栏会话搜索因 @vscode/ripgrep 的 bin/rg 缺失而恒 Search failed（spawn
  ENOENT）：恢复二进制并加 e2e 自愈/具名失败守卫，使读数 (ii) 稳定绿
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-207
---
## Proposal

<!-- dedup-ref --> 机制去重读数（本轮立案时实测，2026-11-27）：`grep -l "^goal_ac: AC-207" tasks/*.md` 命中三份，全部 **done**——`gap-work-segment-browser-density-and-search-expand`（判据本体）、`gap-ac207-expand-all-first-segment-recollapse`（整页重载后首段塌回折叠的修法）、`gap-ac207-partial-message-window-read`（分页窗口未载满的真空绿修法）。按规则 done 不是重复，而是「上一次的修法没能让判据现在为真」的证据。在飞（todo/ready/needs-human）任务里没有一份携带 `goal_ac: AC-207`。`task-granularity-advice.js`（`--touches playwright.config.ts --touches server/modules/providers/services/session-conversations-search.service.ts --touches e2e/transcript-work-segments.spec.ts`）的 `peers[]` 只有 `gap-e2e-playwright-browser-build-drift`（status=ready，共享 `playwright.config.ts`）：它与本条属同一「重装丢二进制 + 预检自愈」类，但修的是 **Playwright 浏览器**二进制、关闭的是 **AC-108**；本条修 **ripgrep** 二进制、关闭 **AC-207**。二者验收独立，且每个任务必须各自携带自己的 `goal_ac`（合成一条会让 AC-207 无在域认领、驱动继续重立案），故**保留独立任务**；两者共用 `playwright.config.ts` 作预检落点，调度器按 Touches 串行即可。

**现状（直接测量，不是台账尾巴）。** AC-207 的 acceptance 是 `npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"`。`.quay/gate-events.jsonl` 尾两条：`2026-11-27T06:05:45.571Z`（goal-sweep）与 `06:06:39.048Z`（goal-cli）均 `fail`/`exit 1`，`treeSha=ed2ae95306d840bdf262897c5350a75ee6403679`。两次的 `error-context.md`（`/home/yale/.cache/quay-e2e-tmp/quay-e2e-QEN6N4/…` 与 `quay-e2e-RE0rPI/…`）失败行逐字相同：

```
TimeoutError: locator.waitFor: Timeout 30000ms exceeded.
  - waiting for getByRole('button').filter({ hasText: 'work-segment' }).first() to be visible
```

即 spec `:389` 的读数 (ii)：侧栏会话搜索的结果行永不出现，页面快照里是 `heading "No results found"`。

**根因（从 trace 与服务端 stderr 逐条读出，不是猜测）。**
1. trace 的 SSE 响应体逐字：`event: title-results` / `data: {"titleResults":[]}` 紧接 `event: error` / `data: {"error":"Search failed"}`（隔离目录 `…/resources/bed01511cd5a541db8ba7ad95d7f708c38ad8d73.dat`）。
2. 服务端 stderr 逐字：`Error searching conversations: Error: spawn /data/home/yale/work/claudecodeui/node_modules/@vscode/ripgrep/bin/rg ENOENT`（syscall `spawn`，path 即上）。
3. `node_modules/@vscode/ripgrep/` 目录存在（mtime `2026-11-26 13:15`），但其 `bin/` 子目录**完全不存在**。该二进制由包自身 `postinstall`（`node ./lib/postinstall.js`，下载到 `bin/`）产出；`rgPath = path.join(__dirname, '../bin/rg')`（`node_modules/@vscode/ripgrep/lib/index.js:5`）。一次未跑 postinstall 的重装把它丢了。
4. 执行链：`runRipgrepFilesWithMatches`（`server/modules/providers/services/session-conversations-search.service.ts:722-811`）`spawn(rgPath,…)` 抛 ENOENT ⇒ `rg.on('error')` 里 `reject(error)`（`:777`）⇒ `searchConversations` 抛出 ⇒ 路由 catch（`server/modules/providers/provider.routes.ts:1175-1178`）只发 `event: error {"error":"Search failed"}`，侧栏渲染 "No results found"。
5. 注入面：`rgPath` 指向**主检出**的 `node_modules`（worktree 全为符号链接），故任何不消费锁文件、或带 `--ignore-scripts` 的重装都会让会话搜索在整台机器上静默坏掉，且与「产品真的没有命中」不可区分。

**为什么前几次修法没兜住。** 三条 done 任务修的都是**判据侧时序**：分页 older 页载满、Vite 整页重载后重展开、全展开正控制的密度读数——它们全部**假设搜索能返回结果**。本轮搜索根本没跑起来（二进制缺失），是比它们都更底层的条件；三者修得再对，`spawn` 仍 ENOENT。这是 `shared-node-modules-native-addon-loss-reds-every-db-criterion` 同一类的「共享 node_modules 丢了下载型二进制」红。

**方向（判据与阈值一行不动）。**
- **自愈 + 可读失败**：在 `playwright.config.ts` 的 owner 进程路径（现有 `isDataDirOwner` 判据，`:123`；worker 继承 `QUAY_E2E_DATA_DIR_OWNER=false` 时跳过）加一次 `ensureRipgrepBinary()`：若 `rgPath` 不存在，执行本仓库 `node_modules/@vscode/ripgrep/lib/postinstall.js` 重装（幂等；本机已有可用的 `rg` 二进制副本可作**离线兜底**，见 Evidence），成功后只打一行稳定前缀 `[e2e] ripgrep:`；重装失败则抛出含二进制路径、命令与 exit code 的可执行错误——让「工具链缺二进制」以自己的话响亮退出，而不是伪装成 30s 的 "No results found"。并发调用用原子 `mkdir` 锁单飞（锁目录放共享 `node_modules/.cache/`，worktree 经符号链接看到同一把锁）。
- **诊断**：`runRipgrepFilesWithMatches` 的 `rg.on('error')` 分支，当 `error.code === 'ENOENT'` 时抛出具名错误（含 `rgPath` 与修复命令 `npm rebuild @vscode/ripgrep`），使路由日志一眼可归因。
- **恢复与验证**：恢复二进制后判据连续 ≥5 次 exit 0，两条假形态仍红。

**⛔ 不做**：不改 `e2e/transcript-work-segments.spec.ts` 的任何断言、阈值（`ROW_LIMIT=12`、`PX_LIMIT=556`、`PRE_MERGE_BASELINE_ROWS/PX`）或夹具；不改 `groupWorkSegments` 的产品语义；不加 retries / skip / `--repeat-each`；不把判据命令换成别的入口；网络下载不是唯一路径（离线副本兜底）。

## AC

- [ ] 二进制可自愈：`node -e 'require("./node_modules/@vscode/ripgrep/lib/index.js")'` 与 `test -x node_modules/@vscode/ripgrep/bin/rg` 均退出码 0；`node node_modules/@vscode/ripgrep/lib/postinstall.js` 在二进制缺失的干净副本上产出可执行的 `bin/rg`（幂等：已存在时快速 exit 0）。
- [ ] 预检分支有单测且全绿：`node --test scripts/e2e-ripgrep-preflight.test.mjs` 退出码 0，覆盖 (a) 二进制已就绪 ⇒ 不触发重装、只打 `[e2e] ripgrep:` 行；(b) 缺失 ⇒ 单飞调用一次重装后 re-check 通过；(c) 重装非 0 ⇒ 抛出含路径/命令/exit code 的可执行错误；(d) 并发调用者不并发重装（注入的 exec 不重入）。
- [ ] 搜索 ENOENT 具名错误：注入一个不存在的 `rgPath` 跑 `runRipgrepFilesWithMatches`（或 `searchConversations` 注入抛 ENOENT 的 `scanFiles`），断言抛错消息含二进制路径与 `npm rebuild @vscode/ripgrep`；同目录既有搜索单测全绿。
- [ ] 判据真绿且读数达标：`npx playwright test e2e/transcript-work-segments.spec.ts -g "AC-207"` 连续 ≥5 次退出码 0；每次落盘 `[AC-207] collapsed {"rows":…,"heightPx":…}`（rows<12、px<556）与 `expanded-positive-control {"rows":≥24,…}`，并含预检行 `[e2e] ripgrep:`；逐条入 Evidence。
- [ ] 两条假形态仍红（提交实现后再变异，跑完 `git checkout --` 恢复）：(a) `groupWorkSegments` 首行 `return messages;`（一行一块）⇒ 读数 (i) 红；(b) 关掉 `ChatMessagesPane.tsx` 搜索命中自动展开 ⇒ 读数 (ii) 红。逐条记录变异 diff、逐字失败行。
- [ ] 静态门：`npm run typecheck` 与 `npm run lint` 退出码 0（只改 config/服务也要跑）。

## DoD

- 根因是「`@vscode/ripgrep` 的 `bin/rg` 缺失 ⇒ 搜索 `spawn` ENOENT ⇒ 路由只发 `search failed` ⇒ 侧栏 No results」；修复后能说清它如何不再成立（owner 进程自愈预检 + 服务具名错误），而不是「重试/等更久」。
- 判据安静态连续 ≥5 次 exit 0，读数逐次落盘且落在阈值同侧；两条假形态仍红。
- 恢复的二进制是可执行的 `rg`（`rg --version` 有输出），且 e2e 预检在正常路径只多一次幂等检查、不联网。
- 只动 `## Touches` 列出的文件；若确需改别的文件，先把该文件加进 `## Touches` 再写。

## Touches

- playwright.config.ts (owner-process 预检 ensureRipgrepBinary；沿用现有 isDataDirOwner 判据)
- server/modules/providers/services/session-conversations-search.service.ts (spawn ENOENT 具名错误)
- scripts/e2e-ripgrep-preflight.mjs (new)
- scripts/e2e-ripgrep-preflight.test.mjs (new)
- e2e/transcript-work-segments.spec.ts (判据本体；断言/阈值/夹具不变，仅作验收)
- tasks/gap-ac207-search-ripgrep-binary-missing.md

## Evidence

**直接测量（本轮）。**
- gate 尾：`.quay/gate-events.jsonl` `2026-11-27T06:05:45.571Z`（goal-sweep）与 `06:06:39.048Z`（goal-cli）均 `fail`，`treeSha=ed2ae95306d840bdf262897c5350a75ee6403679`。
- 失败行（两次同形）：`TimeoutError: locator.waitFor: Timeout 30000ms exceeded. - waiting for getByRole('button').filter({ hasText: 'work-segment' }).first() to be visible`（spec `:389`）。
- SSE 响应（trace 解包）：`event: title-results` / `data: {"titleResults":[]}` / `event: error` / `data: {"error":"Search failed"}`（`…/resources/bed01511cd5a541db8ba7ad95d7f708c38ad8d73.dat`，94 字节）。
- 服务端 stderr：`Error searching conversations: Error: spawn /data/home/yale/work/claudecodeui/node_modules/@vscode/ripgrep/bin/rg ENOENT`。
- 磁盘读数：`ls node_modules/@vscode/ripgrep/bin/` ⇒ `No such file or directory`；包目录 mtime `2026-11-26 13:15`；`package.json` scripts `{"postinstall":"node ./lib/postinstall.js"}`；`rgPath` 定义 `node_modules/@vscode/ripgrep/lib/index.js:5`。
- 离线兜底可用：`find /home/yale/.npm/_npx -name rg -type f` 命中 `…/@vscode/ripgrep-linux-x64/bin/rg`（可执行副本，`rg --version` 待执行者复核）；另有多个兄弟 worktree 的 `…/@vscode/ripgrep/bin/rg` 可作副本来源。
- 产品无回归对照：`session-conversations-search.service.ts` 的 `spawn(rgPath,…)`/`reject(error)` 与路由 catch 逐字为既有代码；本轮红是运行环境丢二进制，不是代码 delta。
