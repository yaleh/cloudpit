---
id: gap-ac336-criterion-green-after-ripgrep-binary-repair
title: AC-336 判据红系共享 @vscode/ripgrep bin/rg 缺失（环境回归，非保证退化）：官方 gate 复核转绿 + 承重复核 + 成因溯源
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-ac207-search-ripgrep-binary-missing
goal_ac: AC-336
---
## Proposal

### 现象：判据红在 rg 进程，不在剪枝/分页语义

2026-11-27 本轮直接复核（不是台账尾巴）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` exit 1，读数 `tests 6 / pass 2 / fail 4`；三条失败逐字 `AssertionError [ERR_ASSERTION]: spawn /data/home/yale/work/claudecodeui/node_modules/@vscode/ripgrep/bin/rg ENOENT`，失败行 412 / 442 / 464，都落在 `withPruningSearch` 的真实扫描路径上。磁盘读数：`ls node_modules/@vscode/ripgrep/bin/` ⇒ `No such file or directory`；`which rg` 为空；`node_modules/@vscode/ripgrep/package.json` 的 postinstall 是 `node ./lib/postinstall.js`，`bin/` 由它下载产生。(a) 与 (e) 仍 pass——剪枝与静态检查根本不需要 rg 进程。

### 不是保证退化：同一份代码在二进制在位时 6/6 绿

临时把一份可执行 rg（`/home/yale/.npm/_npx/701a136df8e91a9b/node_modules/@vscode/ripgrep-linux-x64/bin/rg`，`rg --version` = ripgrep 15.0.0）拷到 `node_modules/@vscode/ripgrep/bin/rg` 后，同一条命令 6/6 pass，读数逐字：`[a] in-window=prune-fixture-a,prune-fixture-b,prune-fixture-c scanned=3 scannedThrough=2026-09-01T10:00:00.000Z`、`[b] page1=prune-fixture-a,prune-fixture-b hasMore=true`、`[b] walk=prune-fixture-a,prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] legacy=prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`、`[c] keyset page1=prune-fixture-a,prune-fixture-b page2=prune-fixture-c,prune-fixture-d`、`[d] non-zero turnIndex readings=2,2,2,2`。诊断后已删除该副本，恢复「缺失」状态（只在 node_modules，不入 git）。since/until 预过滤、maxScannedFiles 上限、hasMore/scannedThrough/nextScanFrom、keyset+legacy 双游标、turnIndex、无 fts 的实现都在当前源码里（`session-conversations-search.service.ts` 的 `sinceMs`/`maxScannedFiles`/`hasMore`/`scannedThrough`/`nextScanFrom` 一带有实读，网关侧 `input.since` 透传亦然）。

### 为什么上一轮 done 没有守住

`gap-mcp-session-search-time-pruning-and-stable-cursor`（done，goal_ac: AC-336）交付的实现仍在树里；判据 (a)–(e) 的断言一条未退化。本轮红与代码无关：共享 node_modules 在一次没跑 postinstall 的重装里丢了 `bin/rg`（包目录 mtime 2026-11-26 13:15）。判据把「rg 进程存在」当环境前提，(b)(c)(d) 留空 `scanFiles` 缝、走真实扫描器，于是环境缺件直接变成判据红。

### 方案（最小切片，不改语义）

1. **官方复核**：在二进制修复已经完成的树上执行 `quay goal gate AC-336 --root /data/home/yale/work/claudecodeui`，记录 exit 与 verdict，要求 ledger 尾翻成 pass。判据文本与断言一字不动——这不是「改判据让它变绿」。
2. **承重复核**：确认假形态仍红——删掉 `session-conversations-search.service.ts` 的 `slice(0, maxScannedFiles)` 守卫（`:1276` 一带）或令 `hasMore` 恒 false ⇒ (b) 在 `hasMore`/`nextCursor` 断言上失败；逐字记录变异 diff 与失败行，`git checkout --` 恢复后复跑绿。
3. **成因溯源（唯一的代码改动）**：在判据文件头加一段注释，写明失败签名 `spawn .../@vscode/ripgrep/bin/rg ENOENT` ⇒ 先查共享 `@vscode/ripgrep` 的 `bin/rg` 与 `npm rebuild @vscode/ripgrep`，并点名 `gap-ac207-search-ripgrep-binary-missing` 的修复入口。注释不改变任何断言、import 或执行路径。
4. **回归**：`mcp-session-search.test.ts`、`mcp-read-tools.test.ts`、`mcp-english-only.test.ts` 仍绿；`npm run typecheck`、`npm run lint` 退出 0。

### 边界（不做）

不改 AC-336 的 criterion 文本或断言；不改搜索服务/网关/schema 的产品行为；不重复 `gap-ac207-search-ripgrep-binary-missing` 的二进制恢复、playwright owner 自愈与 ENOENT 具名错误（那是它的验收面）；不给 (b)(c)(d) 加注入替身来绕开真实扫描器。

<!-- dedup-ref --> 与在飞任务的关系（验收对象不同，保留独立任务）：`gap-ac207-search-ripgrep-binary-missing`（ready，goal_ac: AC-207）负责可复现的二进制恢复与 e2e 自愈/具名错误；本任务只负责 AC-336 判据的官方复核、假形态承重证据与成因注释。两条 Touches 不相交，故用 `depends_on` 把本任务挂到它完成后复核。

## AC

- [x] 二进制修复到位后，逐字运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` 退出码 0，读数 `tests 6 / pass 6 / fail 0`（在合并后的分支上实测并记录；Evidence 贴出 [a]–[d] 六行读数）。
- [x] `quay goal gate AC-336 --root /data/home/yale/work/claudecodeui` 退出 0、verdict `pass`；记录 reason 与 GateEvent 时间戳，ledger 尾为 pass。
- [x] 假形态承重：删掉 `server/modules/providers/services/session-conversations-search.service.ts` 的 `slice(0, maxScannedFiles)` 守卫（或令 `hasMore` 恒 false）⇒ 判据失败且失败行落在 (b) 的 `hasMore`/`nextCursor` 断言；逐字记录变异 diff 与失败行，用 `git checkout -- server/modules/providers/services/session-conversations-search.service.ts` 恢复后复跑退出码 0；最终提交里该服务文件无改动。
- [x] 判据文件头含成因注释：`grep -c "ripgrep" server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` ≥ 1，注释含 `ENOENT`、`npm rebuild @vscode/ripgrep` 与 `gap-ac207-search-ripgrep-binary-missing`；`git diff` 中该文件没有 `test(` 块或断言被改动，只有注释新增。
- [x] 相邻判据不回归：`npx tsx --tsconfig server/tsconfig.json --test` 逐个跑 `server/modules/mcp-gateway/tests/mcp-session-search.test.ts`、`mcp-read-tools.test.ts`、`mcp-english-only.test.ts` 均退出码 0。
- [x] `npm run typecheck` 与 `npm run lint` 退出码 0。

## Evidence

- **AC1**（合并 develop 后，worktree `gap-ac336-criterion-green-after-ripgrep-binary-repair`）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` exit 0，`tests 6 / pass 6 / fail 0`。六行读数逐字：
  - `[a] in-window=prune-fixture-a,prune-fixture-b,prune-fixture-c scanned=3 scannedThrough=2026-09-01T10:00:00.000Z`
  - `[b] page1=prune-fixture-a,prune-fixture-b hasMore=true`
  - `[b] walk=prune-fixture-a,prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`
  - `[c] legacy=prune-fixture-b,prune-fixture-c,prune-fixture-d,prune-fixture-e`
  - `[c] keyset page1=prune-fixture-a,prune-fixture-b page2=prune-fixture-c,prune-fixture-d`
  - `[d] non-zero turnIndex readings=2,2,2,2`
- **AC2**：`quay goal gate AC-336 --root /data/home/yale/work/claudecodeui --json` exit 0，`verdict: "pass"`，`reason: "acceptance passed (exit 0)"`，GateEvent `timestamp: 2026-11-29T13:32:23.999Z`，`event.id: 054f769f-1d92-42c1-a213-2f7aad2ea717`，`payload.treeSha: 5c905f8577cff9bb2943454be5570c30cf5e9db7`。ledger 尾（`.quay/gate-events.jsonl`）AC-336 历史：fail ×6（10:32:34.082Z … 11:00:06.723Z）→ pass 11:04:53.793Z → pass 13:32:23.999Z，尾为 pass，完成 fail→pass 翻转。
- **AC3** 假形态承重（worktree 内）：
  ```
  diff --git a/server/modules/providers/services/session-conversations-search.service.ts ...
  @@ -1161,7 +1161,7 @@
  -  const slab = Number.isFinite(maxScannedFiles) ? orderedEntries.slice(0, maxScannedFiles) : orderedEntries;
  +  const slab = orderedEntries;
  ```
  exit 1，`ℹ tests 6 / ℹ pass 4 / ℹ fail 2`，失败行逐字：
  ```
  ✖ (b) a small file cap pages: hasMore true, and the cursor walk covers every session once
    AssertionError [ERR_ASSERTION]: a capped first page must report hasMore
        at TestContext.<anonymous> (server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts:413:14)
  ```
  `git checkout -- server/modules/providers/services/session-conversations-search.service.ts` 后 `git diff --stat` 对该文件为空，复跑 exit 0 `tests 6 / pass 6 / fail 0`；最终提交未包含该服务文件的任何改动。
- **AC4**：`grep -c "ripgrep" server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts` = 7；`ENOENT`、`npm rebuild @vscode/ripgrep`、`gap-ac207-search-ripgrep-binary-missing` 各 ≥1；`git diff` 该文件为 `1 file changed, 11 insertions(+)`，全部在文件头注释块内，无 `test(` 块/断言/import 改动。
- **AC5**（逐个跑，均 exit 0）：`mcp-session-search.test.ts` 7/7；`mcp-read-tools.test.ts` 8/8；`mcp-english-only.test.ts` 10/10。
- **AC6**：`npm run typecheck` exit 0（tsc ×3 均通过）；`npm run lint` exit 0（仅既有 warning，无 error）。

## DoD

- 真实落地判据：不是「判据今天碰巧绿了」。要求 (a) AC-336 的官方 gate 在同一条命令上复核为 pass，ledger 尾从 fail 翻成 pass；(b) 承重性由假形态 (b) 仍红证明，而不是由「文件全绿」自证；(c) 本轮环境红的签名在判据文件头有可操作的溯源指引，下一次同签名红能在一步内归因到共享 rg 二进制；(d) 相邻判据、typecheck、lint 全绿。
- 只动 Touches 列出的文件；node_modules 下的临时副本用完删除，不写进 git；不新增表、不写转录副本，AC-336 (e) 仍成立。
- 若确需改 Touches 之外的文件，先把该文件加进 `## Touches` 再写。

L_D 该轴仍暗，理由：本段是判据复核与环境归因，不新增领域能力。
L_G 该轴仍暗，理由：同上。

## Touches

- server/modules/mcp-gateway/tests/mcp-session-search-pruning.test.ts (判据本体：仅文件头加成因注释，断言/夹具/执行路径不变)
- tasks/gap-ac336-criterion-green-after-ripgrep-binary-repair.md
