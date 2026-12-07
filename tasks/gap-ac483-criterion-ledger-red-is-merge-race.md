---
id: gap-ac483-criterion-ledger-red-is-merge-race
title: AC-483 判据台账尾部红是 merge race：M2 resident ACP 实现 566a46eba（16:46:41Z）只提交在
  task 分支，fan-in a4dd0c350（16:55:53Z）才带进 develop；末拍 goal 红 16:55:08.216Z@tree
  dcd1293b 早于落地约 45s —— verification-only 归因入档（当前检出直跑 exit 0，5/5/0），不重新实现
status: todo
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-483
---
## Proposal

来源：本轮 gap-filing 的**直接测量 + ancestry 复核**（不是台账尾巴本身）。GOAL-058 的 AC-483（`goals/AC-483-agy-resident-acp-多轮宿主可用.md`，`status: active`）被判 CURRENTLY FALSE 交办。`.quay/gate-events.jsonl` 里 `item_id=AC-483`、`gate=goal` 共 **13 fail / 0 pass**，首拍 `2026-12-07T15:43:53.123Z`@tree `a630a8165a9ac62b707cac3b6a11ef4021a23519`，末拍 `2026-12-07T16:55:08.216Z`@tree `dcd1293b0b0b9cf23f46e03aaeb3d4d155f90029`，理由逐字皆为 `acceptance failed (exit 1) — Could not find 'server/modules/providers/tests/agy-resident-acp.test.ts'`，`evaluationRoot=/data/home/yale/work/claudecodeui`。认领 AC-483 的唯一实现任务 `agy-provider-m2-resident-acp` 已是 `done`（其 `goal_ac: AC-483`）。

**本轮直接现测：判据在当前检出（`develop`，HEAD `eec3daa7392061684eec9862d9102473af6814c3`）上退出 0（工作树满足 AC-483）。** 出货命令逐字：

```
npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts
```

读数逐字（连跑两次，稳定绿）：

```
ℹ tests 5
ℹ suites 0
ℹ pass 5
ℹ fail 0
ℹ duration_ms 552.348907   (run 1)
ℹ duration_ms 548.450146   (run 2)
```

五条用例名逐字通过：`(a) fake agy completes two turns on the same pid and sessionId`、`(b) session/cancel keeps the pid and accepts the next turn; close leaves no group`、`(c) tool_call/tool_call_update normalize without a provider branch`、`(d) a malformed inbound line is reported and the next reply still resolves`、`(e) agy declares resident with measured features and mounts the driver`。关键读数：两轮 `pid=3200695 sessionId=ba9fbbd1-bc2f-4cdd-98fe-775a5ed123ed stop=end_turn`；cancel/close `pid=3200705 sessionId=83230380-9a05-41dd-8c0d-28a517dce3b2 stopped=true nextTurn=end_turn groupAfterClose=empty closeRequests=6`；跑完 `pgrep -af 'fake-agy|agy acp'` 无残留。判据文件亦在套件发现面内（`find server -name '*.test.ts'` 命中）。

**机制：merge race（修复落地晚于判据测量），不是修复失效。**

- M2 实现提交 `566a46eba`「feat(providers): agy resident ACP host driver (M2)」（`2026-12-08 00:46:41 +0800` = `2026-12-07T16:46:41Z`）**最初只提交在 task 分支 `task/agy-provider-m2-resident-acp` 上**，判据文件正是在该提交里创建的。
- 该分支的 fan-in 落地/翻 done 提交 `a4dd0c350`「tasks: 翻 agy-provider-m2-resident-acp done（driver 机械 fan-in）」（`2026-12-08 00:55:53 +0800` = `2026-12-07T16:55:53Z`）才把 `566a46eba` 带进 `develop`/主检出。
- 末拍红 `2026-12-07T16:55:08.216Z` 测量的树 `treeSha=dcd1293b0b0b9cf23f46e03aaeb3d4d155f90029` **判据文件 ABSENT**（`git cat-file -e dcd1293b…:server/modules/providers/tests/agy-resident-acp.test.ts` → exit 128）；首拍红树 `7840a9d8…` 同样 ABSENT（exit 128）。测试体从未被执行，红在存在性判断。
- 现 `git merge-base --is-ancestor 566a46eba a4dd0c350` = 0、`… develop` = 0、`… HEAD` = 0；`git show develop:server/modules/providers/tests/agy-resident-acp.test.ts | head -3` 命中文件头 `agy provider M2 — resident ACP host driver (AC-483)`。
- 即：**末拍红 `16:55:08.216Z` 比修复落进 develop/主检出 `16:55:53Z` 早约 45 秒**（`16:55:53 − 16:55:08.216 = 44.784s`）。`.quay/goal-round.jsonl` 最新几轮（`16:43:21.098Z`、`16:48:12.921Z`、`16:53:19.265Z`）的 AC-483 goal-ring fact 仍读 fail —— 那是上一拍 gate-event 判决的延续（该几轮评测都发生在 fan-in 落地前），非修复未生效。

⇒ **早先的修复是兜住的**（`agy-provider-m2-resident-acp`，done，净树 5/5/0）；台账 13 拍 fail 尾部是 fan-in 落地与判据测量之间的竞态，不是 AC-483 回归。本条**不重新实现**任何修复。

<!-- dedup-ref --> 机制去重读数（立案时实测）：`grep -rn "^goal_ac: *AC-483" tasks/*.md` 在立案前命中**仅 1 条** —— `tasks/agy-provider-m2-resident-acp.md`，`status:` 逐字 **done**；在飞扫描（`^status:` ∈ todo/ready/needs-human 且 `^goal_ac: *AC-483`）立案时 **0 命中** ⇒ 无在飞认领者，本条不是重复。就近的 `agy-provider-m3-permission-bridge`（status ready）是 `goal_ac: AC-484` 的权限桥，不是本条判据。同族先例 `gap-ac244-criterion-ledger-red-is-merge-race`（`goal_ac: AC-244`）、`gap-ac245-…`（AC-245）、`gap-ac246-…`（AC-246）、`gap-ac247-criterion-ledger-red-is-merge-race`（AC-247）、`gap-ac135-…`（AC-135）、`gap-ac178-…`（AC-178）各为**另一条 AC**，仅归因机制相同。

**残留未钉死假设（如实登记）**：

1. **`.quay/goal-round.jsonl` 的 goal-ring fact 落后于 gate-event**：最新几轮 AC-483 fact 仍读 fail，只是上一拍判决的延续；只有与落地后新 gate-event 同拍的 round 才是新测量。立案时 `pgrep -af goal-driver` 无进程，故「下一轮 goal 评估」的时点由 driver 重启/调度决定，本任务只能提供读数，翻正由 driver 下一轮完成。
2. **判据的 fake 臂与真实臂分工**：本判据只跑 hermetic fake executable 臂（提交物 `server/modules/providers/tests/helpers/fake-agy-executable.ts` + `fixtures/fake-agy.mjs`）；真实 `agy acp` 臂的 pid/sessionId 读数在 `agy-provider-m2-resident-acp` 的 Evidence 里，不在本条重复测量。
3. **AC-484–AC-486 的读数不在本条**：本条只归因 AC-483 的台账尾部红。

本任务是 **verification-only 归因入档**：不改实现、判据、goals、宿主配置一个字节，也不动任何在飞 WIP。

## Plan

1. 建本条隔离 worktree（起点 = 开工时的 `develop`），打印 worktree 路径与 `git rev-parse HEAD`，确认 `git status --porcelain` 空。
2. 在净 worktree 里直跑判据**三次**（`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts`，出货命令逐字不改），逐字抄 `ℹ tests`/`ℹ pass`/`ℹ fail` 与三次退出码；五条用例名逐字入档（稳定绿：三跑读数一致）。
3. 机械复核 merge race 的 ancestry 证据：`git log -1 --format='%H %ci %s' 566a46eba` / `a4dd0c350`；`git merge-base --is-ancestor 566a46eba a4dd0c350; echo $?`（0）、`… develop; echo $?`（0）、`… HEAD; echo $?`（0）；`git cat-file -e 7840a9d8…:server/modules/providers/tests/agy-resident-acp.test.ts`（exit 128）与 `… dcd1293b…:…`（exit 128）；`git show develop:server/modules/providers/tests/agy-resident-acp.test.ts | head -3`（命中）；复算「末拍红 `16:55:08.216Z` < fan-in 落地 `16:55:53Z`」≈ 45s。
4. 从 `.quay/gate-events.jsonl` 抄出 AC-483 `gate=goal` 的 fail 首拍与尾部（含逐字理由、`evaluationRoot`、`treeSha`）；从 `.quay/goal-round.jsonl` 抄出最新 round 的 AC-483 goal-ring fact；用 per-tree 机械判据（`git cat-file -e <treeSha>:<criterion-file>`）把「红树 ABSENT / 现树 PRESENT」对上。
5. 交付只落 `tasks/<本条 id>.md`。

## AC

- [ ] AC1 判据在**净检出**（本条隔离 worktree，起点 = 开工时 `develop`，`git status --porcelain` 空；打印 worktree 路径与 `git rev-parse HEAD`）直跑三次：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts` 均退出 **0**，`ℹ tests 5` / `ℹ pass 5` / `ℹ fail 0` 与五条用例名逐字入档（稳定绿：三跑读数一致）。红态基线（立案读数）：当前检出直跑 exit 0；台账末拍红 `2026-12-07T16:55:08.216Z` 退出 1，红在存在性判断 `Could not find 'server/modules/providers/tests/agy-resident-acp.test.ts'`。
- [ ] AC2 承重的 ancestry 证据机械入档：`git log -1 --format='%H %ci %s' 566a46eba` → M2 实现提交 `2026-12-08 00:46:41 +0800`（task 分支，创建判据文件）；`… a4dd0c350` → fan-in 翻 done `2026-12-08 00:55:53 +0800`（=`16:55:53Z`）；`git merge-base --is-ancestor 566a46eba a4dd0c350; echo $?` → **0**、`… develop; echo $?` → 0、`… HEAD; echo $?` → 0；`git cat-file -e 7840a9d8…:server/modules/providers/tests/agy-resident-acp.test.ts` → exit 128（ABSENT）、`git cat-file -e dcd1293b…:<同文件>` → exit 128（ABSENT）；`git show develop:server/modules/providers/tests/agy-resident-acp.test.ts | head -3` 命中文件头 `agy provider M2 — resident ACP host driver (AC-483)`。命令与逐字输出入档；复算 `16:55:53 − 16:55:08.216 = 44.784s ≈ 45s`。
- [ ] AC3 台账尾巴逐字入档：`.quay/gate-events.jsonl` 里 `item_id=AC-483`、`gate=goal` 的判决计数（立案读数 **13 fail / 0 pass**；若本轮现测后 driver 已写入新 pass，如实写新计数）与首拍/尾部（首 `2026-12-07T15:43:53.123Z`@tree `a630a816`、末红 `2026-12-07T16:55:08.216Z`@tree `dcd1293b`，含逐字理由与 `evaluationRoot=/data/home/yale/work/claudecodeui`），并抄出 `.quay/goal-round.jsonl` 最新 round 的 AC-483 goal-ring fact（立案时 `16:53:19.265Z` 仍读 fail，为旧判决延续）；写明「末拍红（`16:55:08.216Z`）早于 fan-in 落地（`16:55:53Z`）约 45s」；用 per-tree 判据把红树（`7840a9d8`/`dcd1293b`）与现树 / 含修复树（`develop`/`HEAD`）的判据文件存在性直接对上（ABSENT vs PRESENT）。
- [ ] AC4 机制去重复核：`grep -rn "^goal_ac: *AC-483" tasks/*.md` 的命中集合与其 `status:` 逐字入档（立案前 1 条：`agy-provider-m2-resident-acp` → done；本条自身落地后 status 按执行时实际值写）；在飞扫描（`^status:` ∈ todo/ready/needs-human 且 `^goal_ac: *AC-483`）命中的只能是本条自身，须注明；并写明同族先例各为另一条 AC、`agy-provider-m3-permission-bridge` 是 AC-484 而非本条。
- [ ] AC5 承重面未被本条触碰：`git diff --name-only develop...HEAD -- server src goals scripts` **为空**；`server/modules/providers/tests/agy-resident-acp.test.ts`、`server/modules/providers/list/agy/host/agy-host-driver.provider.ts`、`server/modules/providers/services/provider-capabilities.service.ts` 的 blob 与 `develop` 相等（`git diff --stat develop -- <file>` 空）；`git status --porcelain` 与本条开工快照逐字相同（⛔ 未 `stash` / 未 `git checkout --` / 未编辑任何 `server/**`、`goals/**`）。
- [ ] AC6 如实登记：完成记录逐字写明「**被提交的树满足 AC-483**（净树三跑 exit 0、5/5/0）」与「台账 13 拍 fail 尾部由 M2 实现 `566a46eba` 最初只提交在 task 分支、fan-in `a4dd0c350` 于 `16:55:53Z` 才把它带进 develop/主检出、而判据末拍红发生在落地前 45s 造成」，并给出残留未钉死假设（goal-round fact 落后；立案时 goal-driver 无进程，翻正依赖 driver 下一轮；fake 臂与真实臂分工）；⛔ 不得用单元层读数替代判据本体。

## DoD

- 出货命令（`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-resident-acp.test.ts`，逐字不改；⛔ 不改断言、不改判据）在净检出上真的跑过、退出 0，五条用例名与 `5/5/0` 逐字入档 —— 不是复述 AC 文字，不是读台账尾巴。
- merge race 的每一条 ancestry 读数（M2 实现提交时刻、fan-in 翻 done 时刻、被测量红树的 tree sha、`merge-base --is-ancestor` 退出码、`git show develop:…` 命中、红拍/落地时刻差）都能由任何人在同一 checkout 上复现；命令与逐字输出写进完成记录。
- 完成记录明确写出判法：**「修复 `566a46eba` 有效；台账 fail 尾部是 fan-in 落地（`a4dd0c350`，16:55:53Z）与判据末拍测量（16:55:08.216Z）之间的竞态」**，并给出残留未钉死假设。
- 交付物只动 `tasks/<本条 id>.md`：判据、实现、goals 文件、工作树一个字节未动。
- 若净树直跑为**红**（即该红与竞态无关），本条必须**停手上报**：置 `needs-human` 并写明「判据在净检出上也是红的，本条归因不成立，应按缺陷任务重立」—— ⛔ 不得把环境红写成产品绿，也不得据此改断言。

## Touches

- `tasks/gap-ac483-criterion-ledger-red-is-merge-race.md`（自触）
- `server/modules/providers/tests/agy-resident-acp.test.ts`（本条只跑不改：判据本体）
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts`（本条只读不改：resident host driver 实现）
- `goals/AC-483-agy-resident-acp-多轮宿主可用.md`（本条只读不改：criterion/expect 逐字来源）
