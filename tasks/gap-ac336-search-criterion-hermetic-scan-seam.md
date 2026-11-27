---
id: gap-ac336-search-criterion-hermetic-scan-seam
title: AC-336 判据在共享 rg 二进制缺失时不可判：把 (b)(c)(d) 接到现有 scanFiles 注入缝，读法只测剪枝/上限/游标/turnIndex
status: todo
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-336
---
## Proposal

**直接测量（本轮 2026-11-27，不是台账尾巴）。** AC-336 的判据命令逐字运行 exit 1：`npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` 得 tests 6 / pass 2 / fail 4，三条失败逐字为 `AssertionError [ERR_ASSERTION]: spawn /data/home/yale/work/claudecodeui/node_modules/@vscode/ripgrep/bin/rg ENOENT`（失败行 412 / 442 / 464）。磁盘读数：`ls node_modules/@vscode/ripgrep/bin/` ⇒ `No such file or directory`，`which rg` 为空。

**反证：实现没回归，缺的只是二进制。** 临时把一份可执行 rg（`/home/yale/.npm/_npx/701a136df8e91a9b/node_modules/@vscode/ripgrep-linux-x64/bin/rg`，`rg --version` = ripgrep 15.0.0）拷到 `node_modules/@vscode/ripgrep/bin/rg` 后，同一条命令 6/6 pass，读数逐字：`[a] in-window=prune-fixture-a,prune-fixture-b,prune-fixture-c scanned=3 scannedThrough=2026-09-01T10:00:00.000Z`、`[b] page1=prune-fixture-a,prune-fixture-b hasMore=true`、`[b] walk=prune-fixture-a,prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] legacy=prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] keyset page1=prune-fixture-a,prune-fixture-b page2=prune-fixture-c,prune-fixture-d`、`[d] non-zero turnIndex readings=2,2,2,2`。诊断后已删除该副本，恢复「缺失」状态（只在 node_modules，不入 git）。所以 since/until 预过滤、maxScannedFiles 上限、hasMore/scannedThrough/nextScanFrom、keyset+legacy 双游标、turnIndex、无 fts 的实现都在当前 develop 上。

**为什么上一轮修法没兜住。** `gap-mcp-session-search-time-pruning-and-stable-cursor`（status=done，goal_ac: AC-336）交付的实现仍是当前代码；它没有让**判据自足**。判据头注释（218-223 行）明说「A leg that leaves it empty exercises the REAL ripgrep scanner」，于是 (b)(c)(d) 留空 `scanFiles` 缝、落到真实 ripgrep 进程；一次没跑 postinstall 的重装（`node_modules/@vscode/ripgrep` mtime 2026-11-26 13:15）丢了下载物，判据就从「测 AC-336 的保证」变成「测 node_modules 里有没有 rg」。

**方向（断言一条不动，产品代码一律不改）。** 让判据只测它自己的保证：在 `withPruningSearch` 里设置默认的 `seam.scanFiles` 替身——逐个读同一批 transcript 文件、做大小写不敏感的子串匹配（与真实 rg 的 -i 语义一致），返回命中文件集合；(a) 用会记录被扫文件集合的版本覆盖它，(b)(c)(d) 不再落回真实 rg（(a) 末尾的 `delete seam.scanFiles` 改为还原默认替身）。`maxScannedFiles` 仍经 `seam.maxScannedFiles` 注入，`SESSIONS`/`SINCE_MID`/`SMALL_FILE_CAP`/`KEYWORD` 四个夹具常量逐字不动；判据头注释同步改写为「扫描器一律注入」。为防「注入 = 放水」，必须用同一份注入替身跑假形态：删掉 `server/modules/providers/services/session-conversations-search.service.ts` 的 `slice(0, maxScannedFiles)` 守卫（`:1276` 一带）或令 `hasMore` 恒 false ⇒ (b) 必须红；并且注入后的六行读数必须与上面真实 rg 基线逐字一致，只有两条都成立，替身才被证明仍能判 AC-336。

<!-- dedup-ref --> 与在飞任务的关系（机制不同，保留独立任务）：`gap-ac207-search-ripgrep-binary-missing`（ready，goal_ac: AC-207）修的是**产品**——恢复 `@vscode/ripgrep` 二进制、在 playwright owner 进程加 `ensureRipgrepBinary()` 自愈、把服务端 ENOENT 变成具名错误，落点是 `playwright.config.ts` / 搜索服务 / `scripts/e2e-ripgrep-preflight*`。本条修的是**判据**——让 AC-336 的读法不再依赖该二进制，落点只有判据文件。两条 Touches 不相交、验收独立；AC-207 不会让 tsx 判据自愈，本条也不恢复二进制。

## AC

- [ ] 二进制不在时判据仍绿：把 `node_modules/@vscode/ripgrep/bin/rg` 临时挪走（若本就不存在则先记录 `test ! -e node_modules/@vscode/ripgrep/bin/rg && echo absent`），逐字运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` 退出码 0、6/6 pass；跑完还原被挪走的二进制。Evidence 贴出 absent 读数、6/6 汇总与 [a]–[d] 六行读数。
- [ ] 四条 leg 都用注入缝：(b)(c)(d) 均经 `seam.scanFiles` 注入，`grep -n "seam.scanFiles" server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` 显示至少四处注入/还原点，(a) 末尾不再是裸 `delete seam.scanFiles`；判据头注释已同步说明「扫描器一律注入」。
- [ ] 读数与真实 rg 基线逐字一致：改后 `[b] page1=prune-fixture-a,prune-fixture-b hasMore=true`、`[b] walk=prune-fixture-a,prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] legacy=prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] keyset page1=prune-fixture-a,prune-fixture-b page2=prune-fixture-c,prune-fixture-d`、`[d] non-zero turnIndex readings=2,2,2,2`，与 Proposal 记录的真实 rg 基线相同。
- [ ] 断言未被削弱：改动前后逐子测试比对 `assert` 条数只增不减；`SESSIONS` 五条、`SINCE_MID='2026-09-01T09:30:00.000Z'`、`SMALL_FILE_CAP=2`、`KEYWORD='pruneword'` 逐字不变；(a) 的扫描集合断言与 (e) 的静态检查原样保留。
- [ ] 假形态在注入替身下仍红：提交实现后，删掉 `session-conversations-search.service.ts` 的 `slice(0, maxScannedFiles)` 守卫（或令 `hasMore` 恒 false）⇒ (b) 失败，逐字记录变异 diff、失败行与 `git checkout -- server/modules/providers/services/session-conversations-search.service.ts` 恢复命令；恢复后判据再次退出码 0。
- [ ] 相邻判据不回归：`npx tsx --tsconfig server/tsconfig.json --test` 逐个跑 `server/modules/mcp-gateway/tests/mcp-session-search.test.ts`、`mcp-read-tools.test.ts`、`mcp-english-only.test.ts` 均退出码 0；`npm run typecheck` 退出码 0。

## DoD

- 在二进制缺失的树上真实跑判据命令 exit 0，逐字留下 6/6 汇总与 [a]–[d] 六行读数，且这些读数与真实 rg 基线一致——证明改的是判据的外部依赖，不是放宽了判据。
- 假形态 (b) 在注入替身下真的红：留下变异 diff、逐字失败行与恢复命令，恢复后复跑绿。只有「测试文件改完能过」不算完成。
- 只动 Touches 列出的文件；`node_modules` 下的临时副本/挪动用完还原，不写进 git；不新增表、不写转录副本，AC-336 (e) 仍成立。
- 若确需改 Touches 之外的文件，先把该文件加进 `## Touches` 再写。

## Touches

- server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts (判据本体：(b)(c)(d) 接入 seam.scanFiles 注入替身，断言/夹具/基线读数不变)
- tasks/gap-ac336-search-criterion-hermetic-scan-seam.md
