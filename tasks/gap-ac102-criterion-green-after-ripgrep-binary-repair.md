---
id: gap-ac102-criterion-green-after-ripgrep-binary-repair
title: AC-102 判据红系共享 @vscode/ripgrep bin/rg 缺失（环境回归，非保证退化）：二进制修复后官方 gate 复核转绿 +
  承重复核 + 成因溯源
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
goal_ac: AC-102
---
## Proposal

### 现象：判据红在 rg 进程，不在过滤语义

2026-11-27 本轮直接复核（不是台账尾巴）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/projects/tests/session-filter-realdata.test.ts` exit 1，读数 `tests 2 / pass 1 / fail 1`。失败的是主判据 `real-data: the rule set through the PUT route hides exactly the auto sessions on every read path`，首行失败签名逐字：

```
__REALDATA_FAIL__ spawn /data/home/yale/work/claudecodeui/node_modules/@vscode/ripgrep/bin/rg ENOENT [readings: project=/data/home/yale/work/claudecodeui total=4679 hidden=4272 visible=407 hiddenProbe="claudecodeui-fix-worker"#1148 visibleProbe="运行服务的 develop 分支版本"#1]
```

失败落在第三条读取路径（标题搜索：`searchConversations(...)` 的内容扫描 `spawn` ripgrep）。第二颗测试 `real-data: server-side filtering is what makes total/hasMore describe the visible stream`（可执行反假守卫）仍 pass，因为它不经过搜索路径。分页 / includeHidden / keepSessionIds / 最近会话聚合 / 重开连接这些断言在本轮都在 rg 之前跑完，没有报错。

磁盘读数（本轮）：`ls node_modules/@vscode/ripgrep/bin/` ⇒ `No such file or directory`；`which rg` 为空；`node_modules/@vscode/ripgrep/package.json` 的 `scripts.postinstall = "node ./lib/postinstall.js"`（包版本 1.17.1），`bin/` 由它下载产生；包目录 mtime 2026-11-26 13:15。gate ledger 的 AC-102 尾两条（`2026-11-27T08:53:52Z` goal-sweep 与 `08:54:55Z` goal-cli）均 `fail`，`treeSha=48c8d2ca015a2ac7a0b811f0691cb42a31b51b77`，reason 只留下截断的 stdout，没有成因行——本轮直接复核才把它读出来。

### 不是保证退化：同一份代码在二进制在位时 2/2 绿

临时把一份可执行 rg（`/home/yale/.npm/_npx/701a136df8e91a9b/node_modules/@vscode/ripgrep-linux-x64/bin/rg`，`rg --version` = ripgrep 15.0.0）拷到 `node_modules/@vscode/ripgrep/bin/rg`，同一条判据命令 **exit 0**，读数 `tests 2 / pass 2 / fail 0`，逐字：`__REALDATA__ [readings: project=/data/home/yale/work/claudecodeui total=4679 hidden=4272 visible=407 hiddenProbe="claudecodeui-fix-worker"#1148 visibleProbe="运行服务的 develop 分支版本"#1]`、`__REALDATA_ANTIFAKE__ client-shape total=4679 rows=5 | server-shape total=407 rows=5`、`__REALDATA_ANTIFAKE__ mixed page offset=0 hidden=2 visible=3`。诊断后已删除该副本，恢复「缺失」状态（只在 node_modules，不入 git）。⇒ 过滤机制（三条读取路径 + 反假守卫）没有退化；本轮红是运行环境丢了下载型二进制。

### 为什么上一轮 done 没有守住

两条 done 任务（`gap-session-filter-realdata-criterion` 建仪器、`gap-session-filter-realdata-criterion-determinism` 去随机化 + 首行可归因）交付的判据与断言仍在树里，一条未退化。它们把「rg 进程存在」当环境前提：标题搜索路径走真实 `searchConversations`，没有注入替身。共享 `node_modules` 在一次未跑 postinstall 的重装里丢了 `bin/rg`（包目录 mtime 2026-11-26 13:15），同一个成因已在 `gap-ac207-search-ripgrep-binary-missing` 与 `gap-ac336-criterion-green-after-ripgrep-binary-repair` 各自立案；于是环境缺件直接变成判据红。

AC-102 的 expect 文本里「292 个会话 / total=30 / hiddenCount=262」是 2026-09-20 的读数；判据文件已由 `196c24957` 改为在副本上现算（当前 `total=4679 hidden=4272 visible=407`），所以本任务**不**更新或硬编码任何数字，也不改 criterion 文本。

### 方案（最小切片，不改语义）

1. 二进制修复到位后，逐字复跑判据，记录 2/2 绿与三条读数。
2. **官方复核**：`quay goal gate AC-102 --root /data/home/yale/work/claudecodeui`，要求 exit 0 / verdict `pass`，ledger 尾从 fail 翻成 pass。判据文本与断言一字不动——这不是「改判据让它变绿」。
3. **承重复核**：临时删掉 `server/modules/database/repositories/sessions/sessions.db.ts` 的 `AND session_id NOT IN (SELECT value FROM json_each(?))` 片段（或等价地不把 `keepSessionIds` 传进 visibility），使运行中会话重新被隐藏 ⇒ 主判据的 `keepSessionIds must add exactly the listed session` 断言变红；逐字记录变异 diff 与失败行，`git checkout -- server/modules/database/repositories/sessions/sessions.db.ts` 恢复后复跑 2/2 绿；最终提交里该文件无改动。同时保留可执行反假守卫（第二颗测试）作为「过滤搬到客户端 ⇒ total/hasMore 断言红」的常态化承重证据，贴出两行 `__REALDATA_ANTIFAKE__`。
4. **成因溯源（唯一的代码改动）**：在判据文件头加一段注释，写明失败签名 `spawn …/@vscode/ripgrep/bin/rg ENOENT` ⇒ 先查共享 `@vscode/ripgrep` 的 `bin/rg` 与 `npm rebuild @vscode/ripgrep`，并点名修复入口 `gap-ac207-search-ripgrep-binary-missing`。注释不改变任何断言、import 或执行路径。

### 边界（不做）

不改 AC-102 的 criterion 文本或断言、不改 expect 里的旧数字；不改过滤服务/路由/报表的产品行为；不重复 `gap-ac207-search-ripgrep-binary-missing` 的二进制恢复、playwright owner 自愈与 ENOENT 具名错误（那是它的验收面）；不给标题搜索加注入替身来绕开真实搜索路径；不在 node_modules 留临时副本。

<!-- dedup-ref --> 与在飞任务的关系（验收对象不同，保留独立任务）：`gap-ac207-search-ripgrep-binary-missing`（status=ready，goal_ac: AC-207）负责可复现的二进制恢复与 e2e 自愈/具名错误，是本任务的前置；`gap-ac336-criterion-green-after-ripgrep-binary-repair`（status=todo，goal_ac: AC-336）是同一环境成因下**另一条判据**的官方复核，Touches 与本任务不相交。两条 done 的 `goal_ac: AC-102` 任务不是重复，而是「上一次的修法没能让判据现在为真」的证据（done 不是 duplicate）。本条只负责 AC-102 判据的官方复核、假形态承重证据与成因注释。

## AC

- [x] 二进制前置成立：在 AC-207 修复后的树上，`test -x node_modules/@vscode/ripgrep/bin/rg` 与 `node_modules/@vscode/ripgrep/bin/rg --version` 均退出 0。
- [x] 判据绿：逐字运行 `npx tsx --tsconfig server/tsconfig.json --test server/modules/projects/tests/session-filter-realdata.test.ts` 退出码 0，读数 `tests 2 / pass 2 / fail 0`；Evidence 贴出 `__REALDATA__` 与两行 `__REALDATA_ANTIFAKE__`。
- [x] 官方复核：`quay goal gate AC-102 --root /data/home/yale/work/claudecodeui` 退出 0、verdict `pass`；记录 reason、GateEvent 时间戳与 treeSha，`.quay/gate-events.jsonl` 的 AC-102 尾条为 pass。
- [x] 假形态承重（keepSessionIds）：临时删掉 `server/modules/database/repositories/sessions/sessions.db.ts` 的 `AND session_id NOT IN (SELECT value FROM json_each(?))` 片段 ⇒ 判据失败且失败行落在 `keepSessionIds must add exactly the listed session` 断言；逐字记录变异 diff 与失败行，`git checkout -- server/modules/database/repositories/sessions/sessions.db.ts` 恢复后复跑退出码 0；最终提交里该文件无改动。
- [x] 假形态承重（客户端过滤）常态化：同一轮输出含两行 `__REALDATA_ANTIFAKE__`，且 `real-data: server-side filtering is what makes total/hasMore describe the visible stream` 为 pass（它断言 client-shape total=全库 与 server-shape total=可见集不相等）。
- [x] 判据文件头含成因注释：`grep -c "ripgrep" server/modules/projects/tests/session-filter-realdata.test.ts` ≥ 1，注释含 `ENOENT`、`npm rebuild @vscode/ripgrep` 与 `gap-ac207-search-ripgrep-binary-missing`；`git diff` 中该文件没有 `test(` 块、断言或 import 被改动，只有注释新增。
- [x] 相邻判据不回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/projects/tests/projects-session-filter.integration.test.ts` 退出码 0。
- [x] `npm run typecheck` 与 `npm run lint` 退出码 0。

## DoD

- 真实落地判据：不是「判据今天碰巧绿了」。要求 (a) AC-102 的官方 gate 在同一条命令上复核为 pass，ledger 尾从 fail 翻成 pass；(b) 承重性由 keepSessionIds 变异仍红证明，而不是由「文件全绿」自证；(c) 本轮环境红的签名在判据文件头有可操作的溯源指引，下一次同签名红能在一步内归因到共享 rg 二进制；(d) 相邻判据、typecheck、lint 全绿。
- 只动 Touches 列出的文件；变异验证的目标文件在提交前恢复原样，不算落地改动；node_modules 下的临时副本用完删除，不写进 git；若确需改 Touches 之外的文件，先把该文件加进 `## Touches` 再写。

## Touches

- server/modules/projects/tests/session-filter-realdata.test.ts (判据本体：仅文件头加成因注释；断言/夹具/执行路径不变)
- tasks/gap-ac102-criterion-green-after-ripgrep-binary-repair.md

## Evidence

工作树 `gap-ac102-criterion-green-after-ripgrep-binary-repair`（branch `task/gap-ac102-criterion-green-after-ripgrep-binary-repair`，实现提交 `a6067e732`），node_modules 经符号链接共享主检出。

### AC1 二进制前置

- `test -x node_modules/@vscode/ripgrep/bin/rg` ⇒ exit 0；`node_modules/@vscode/ripgrep/bin/rg --version` ⇒ `ripgrep 15.0.0 (rev 3a612f88b8)`，`features:+pcre2`，exit 0。二进制由前置任务 `gap-ac207-search-ripgrep-binary-missing`（已 done）恢复，mtime 2026-11-29 19:02。

### AC2 判据绿

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/projects/tests/session-filter-realdata.test.ts` ⇒ **exit 0**，`tests 2 / pass 2 / fail 0`，`duration_ms 18003.99`。
- `__REALDATA__ [readings: project=/data/home/yale/work/claudecodeui total=4679 hidden=4272 visible=407 hiddenProbe="claudecodeui-fix-worker"#1148 visibleProbe="运行服务的 develop 分支版本"#1]`

### AC3 官方复核

- `quay goal gate AC-102 --root /data/home/yale/work/claudecodeui` ⇒ **exit 0**，`verdict: pass`，`reason: acceptance passed (exit 0)`，`timestamp: 2026-11-29T13:28:41.979Z`，`treeSha: 33ed16c79d5829dc332ff65edf62e20259f502e6`，`event.id: 0e0b6933-ee12-4c36-b7ef-d4d6e907fd84`。
- `.quay/gate-events.jsonl` AC-102 尾条逐字：`{"id":"0e0b6933-ee12-4c36-b7ef-d4d6e907fd84","item_id":"AC-102","pipeline_id":"AC-102","gate":"goal","actor":"goal-cli","verdict":"pass","timestamp":"2026-11-29T13:28:41.979Z","payload":{"reason":"acceptance passed (exit 0)","evaluationRoot":"/data/home/yale/work/claudecodeui","treeSha":"33ed16c79d5829dc332ff65edf62e20259f502e6"}}` ⇒ 尾条 pass（此前 2026-11-27 的 fail 已被本轮的 pass 覆盖为尾条）。

### AC4 keepSessionIds 承重（已恢复）

- 目标文件 `server/modules/database/repositories/sessions/sessions.db.ts`（未进 Touches，仅用于变异验证；提交前已恢复，`git status --porcelain` 对该文件为空）。
- 变异 A（按 AC 字面删 `AND session_id NOT IN (SELECT value FROM json_each(?))` 片段 + 清空 params，等价于不再按 keepSessionIds 放行）：
  - diff：`-      AND session_id NOT IN (SELECT value FROM json_each(?)))` + `+      )"`，`-    params: [JSON.stringify(visibility.keepSessionIds)],` + `+    params: [],`
  - 结果：**exit 1**，`__REALDATA_FAIL__ a kept session joins the visible total [readings: ...]`。说明：删掉整段会同时改变 count/hiddenCount 查询，故主判据先在该函数更靠前的 keepSessionIds 断言（`a kept session joins the visible total`，:440）红，尚未走到 :455。
- 变异 B（AC 给出的等价机制「不把 keepSessionIds 传进 visibility」，收窄到分页行查询 `getSessionsByProjectPathPage`，使 total/hiddenCount 仍正确、只有行集合忽略 kept id）：
  - diff：`-    const nameClause = buildNameVisibilityClause(db, visibility);` + `+    const nameClause = buildNameVisibilityClause(db, visibility ? { ...visibility, keepSessionIds: [] } : visibility);`
  - 结果：**exit 1**，逐字 `__REALDATA_FAIL__ keepSessionIds must add exactly the listed session and nothing else [readings: project=/data/home/yale/work/claudecodeui total=4679 hidden=4272 visible=407 ...]`；`AssertionError [ERR_ASSERTION]: keepSessionIds must add exactly the listed session and nothing else`。
- `git checkout -- server/modules/database/repositories/sessions/sessions.db.ts` 恢复 ⇒ `git status --porcelain` 空；复跑判据 ⇒ **exit 0**，`tests 2 / pass 2 / fail 0`。最终提交 `a6067e732` 中该文件无改动。

### AC5 客户端过滤反假守卫常态化

- 同一轮（AC2/恢复后那次）输出逐字含：
  - `__REALDATA_ANTIFAKE__ client-shape total=4679 rows=5 | server-shape total=407 rows=5`
  - `__REALDATA_ANTIFAKE__ mixed page offset=0 hidden=2 visible=3`
- `real-data: server-side filtering is what makes total/hasMore describe the visible stream` ⇒ ✔ pass（client-shape total=全库 4679 ≠ server-shape total=可见集 407）。

### AC6 文件头成因注释

- `grep -c "ripgrep" server/modules/projects/tests/session-filter-realdata.test.ts` = **7**（≥1）；`ENOENT` 出现 2 次、`npm rebuild @vscode/ripgrep` 1 次、`gap-ac207-search-ripgrep-binary-missing` 1 次。
- `git diff --stat` 该文件：`1 file changed, 12 insertions(+)`，全部为新增注释行；无 `test(` 块、断言或 import 改动。

### AC7 相邻判据不回归

- `npx tsx --tsconfig server/tsconfig.json --test server/modules/projects/tests/projects-session-filter.integration.test.ts` ⇒ **exit 0**，`tests 3 / pass 3 / fail 0`。

### AC8 静态门

- `npm run typecheck`（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json 三条 tsc 链）⇒ **exit 0**。
- `npm run lint` ⇒ **exit 0**（仅既有 warning，无新增 error）。

该轴仍暗,理由:本次仅新增判据文件头注释，未新增包、目录、依赖或架构边，架构 L_D/L_G 无新增读数。
