---
id: gap-ac537-criterion-red-is-main-checkout-landing-lag
title: AC-537 判据红是主检出落地滞后：MU-09 账本 46126d787 只在 develop（fan-in c188bb294 @
  21:08:33），主检出 author 仍停 20:40:50 的 d0053da50；净 develop worktree 直跑 5/5 pass ——
  verification-only 归因，不重新实现账本
status: ready
labels:
  - gap
  - shared-instance
  - multi-user
  - security
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-537
---
## Proposal

来源：本轮 gap-filing 的直接测量 + 既有台账，不是台账尾巴的复述。AC-537（GOAL-067，`goals/AC-537-授权与操作可追溯的独立账本.md`）criterion 逐字：

```
npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-audit.test.ts
```

goal store 最近 evidence：`2026-12-18T13:20:33.963Z`（本地 21:20:33）`verdict=fail`，reason 逐字 `acceptance failed (exit 1) — Could not find 'server/modules/auth/tests/shared-instance-audit.test.ts'`；firstAt `2026-12-18T00:09:27.913Z`。认领 AC-537 的唯一任务 MU-09 `status: done`。按「merge ≠ done」复核它是否真的没兜住，结论是**兜住了，只是落地晚于主检出的最后一次同步**：

- 修复提交 `46126d787`「feat(auth): shared-instance approval and operation ledger (MU-09)」`2026-12-18 14:44:25 +0800`（16 files / +1333 −104），创建 `approval-ledger.ts` / `approval-ledger.store.ts` / `shared-instance-audit.test.ts` / `shared-instance-approval-ledger.test.ts` / 账本 schema 与 REST/WS/MCP 三条适配器。它最初只提交在 task 分支。
- fan-in `c188bb294`「tasks: 翻 MU-09 done（driver 机械 fan-in）」`2026-12-18 21:08:33 +0800` 才把它带进 develop；`446265b10`（audit test 走模块 barrel）与 `0f782f8c9`（duration baseline）随后补齐。
- 主检出 `/data/home/yale/work/claudecodeui` 当前 branch `author`，HEAD `d4f31ef9b`（`21:21:10`），最后一次 merge develop 是 `d0053da50` @ `20:40:50` —— 比 MU-09 fan-in 早 28 分钟。`git rev-list --left-right --count author...develop` = `2  12`；`git merge-base --is-ancestor 46126d787 HEAD` 与 `… c188bb294 HEAD` 均 rc=1，对 develop 均 rc=0；主检出 `test -f server/modules/auth/tests/shared-instance-audit.test.ts` rc=1。⇒ `13:20:33.963Z` 那拍 gate 测的是不含账本的 author 树，`Could not find` 是判据文件 ABSENT 的读数，不是授权/账本行为回归。

本轮立案现测（净 develop worktree `/data/home/yale/work/ac537-verify`，detached @ develop `e8cb75876`，`node_modules` symlink 到主检出，`git status --porcelain` 空）：criterion exit 0，`tests 5 / pass 5 / fail 0 / duration_ms 3349.57`；同树 `shared-instance-approval-ledger.test.ts` exit 0，`tests 8 / pass 8 / fail 0`，八条用例覆盖 record 六字段、UPDATE/DELETE 被数据库拒绝、幂等 key 单次生效、并发单次生效、Reader denied 不写业务状态、Owner 归属、query/export 无 payload/secret、单用户直通。

⇒ 机制是**主检出落地滞后（landing lag）**，不是账本失效：上一轮修复在 develop 上仍然成立。本条 verification-only：不改实现、判据、goal 文件一个字节，不重新实现账本。若净 develop 树上判据为红，本条必须停手上报为缺陷任务，不得把环境红写成产品绿、不得改断言。

<!-- dedup-ref --> 关联不重复：MU-09（`goal_ac: AC-537`，status done）是上一轮认领者；在飞扫描（todo/ready/needs-human）0 命中。`gap-ac-533-reader-criterion-test-path`（`goal_ac: AC-533`，ready）写的是另一个判据文件 `shared-instance-reader.test.ts`，不同 AC、不同文件。MU-10（`goal_ac: AC-536`，ready）的 Touches 含 `approval-ledger.ts`（并发验证），本条只读该文件；保持 separate：独立验收面（AC-537 判据回绿归因），且本条不改账本实现，与 MU-10 的并发面不合并。

## Plan

1. 在隔离 worktree（起点 = 开工时 develop；`node_modules` symlink 到主检出；`git status --porcelain` 空）直跑 criterion 两次，逐字记录 worktree 路径、`git rev-parse HEAD`、tests/pass/fail 与五条用例名。
2. 同树跑 `shared-instance-approval-ledger.test.ts`，逐字记录 append-only（UPDATE/DELETE 被拒绝）、`query({actorUserId,target,since})`、同 key 顺序与并发只 apply 一次且仅 1 行、Reader denied 无业务状态、Owner 管理事件归属、export 无 payload/secret 的读数，补齐 expect 中 criterion 未逐条覆盖的两臂。
3. 机械复核落地滞后的 ancestry：`git log -1 --format='%H %ci %s'` 取 `46126d787` / `c188bb294` / 主检出 HEAD；主检出 `git merge-base --is-ancestor 46126d787 HEAD; echo $?` 与 `… c188bb294 HEAD; echo $?`；对 develop 同样两条；`git rev-list --left-right --count author...develop`；主检出 `test -f server/modules/auth/tests/shared-instance-audit.test.ts; echo $?`。
4. 从 goal store 与 `.quay/gate-events.jsonl` 抄 AC-537 的 fail 读数（`13:20:33.963Z`）与时间戳，并与 `c188bb294` 的 `21:08:33 +0800` 比较先后。
5. 复核主检出同步状态：若开工时 `git -C <主检出> merge-base --is-ancestor c188bb294 HEAD` = 0，则在主检出直跑 criterion 并记录 exit 0 与 `payload.treeSha` == `git rev-parse HEAD^{tree}`；若仍落后，只逐字记录落后读数并写明「主检出同步归 mechanical manager merge，本条不手工改写」，不得伪造 pass。
6. 交付只在 `tasks/<id>.md`；收工前 `git diff --name-only develop..HEAD` 与 `git status --porcelain` 对账，确认未编辑任何 `server/**`、`scripts/**`、`goals/**`。

## AC

- [x] AC1 净 develop worktree 直跑 criterion 两次：`npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-audit.test.ts` 均 exit 0，两次读数均为 tests 5 / pass 5 / fail 0；五条用例名逐字入档；worktree 路径、`git rev-parse HEAD`、`git status --porcelain` 为空三项入档。— 读数：worktree = `/data/home/yale/work/claudecodeui-worktrees/gap-ac537-criterion-red-is-main-checkout-landing-lag`；`git rev-parse HEAD` = `f4caf982257a1e0c57d45f8a983c09000a993e75`（开工时 develop，`node_modules` symlink 到主检出）；开工 `git status --porcelain` 为空。Run1 exit 0，`tests 5 / pass 5 / fail 0 / duration_ms 3432.758936`；Run2 exit 0，`tests 5 / pass 5 / fail 0 / duration_ms 1818.404198`。五条用例名：`a Writer approval over REST lands in the ledger with its Principal`、`a Writer approval over WebSocket lands in the same ledger`、`a Writer approval over MCP lands in the same ledger`、`a Reader is refused on every surface before the business layer runs`、`the ledger export names no payload or secret`。
- [x] AC2 同树 `npx tsx --tsconfig server/tsconfig.json --test server/modules/auth/tests/shared-instance-approval-ledger.test.ts` exit 0（tests 8 / pass 8 / fail 0），并逐字记录 append-only UPDATE/DELETE 被拒绝、query 按 actor/target/since 返回、同 idempotency key 顺序两次与并发两次均只 apply 1 次且仅 1 行、Reader denied 不写业务状态、Owner 管理事件归属、export 不含 payload/secret 的读数。— 读数：exit 0，`tests 8 / pass 8 / fail 0 / duration_ms 375.507708`；八条用例：`an approval record carries actor, role, capability, target, decision, result and timestamp`、`the ledger is append-only: UPDATE and DELETE are refused by the database`、`a repeated idempotency key applies once and returns the idempotent row`、`two concurrent submissions of one key apply exactly once`、`a Reader is denied by the gate before any business state is written`、`Owner management events are attributed to the Owner and its capability`、`query and export carry no request payload or secret`、`single-user mode applies the decision without writing a ledger row`。断言读数：append-only — `UPDATE … SET decision` 与 `DELETE` 均 `assert.throws(/append-only/)`，拒绝后 `query({target:'req-fields'}).length === 1`；query — `query({target})` 返回该行，`query({actorUserId})` 返回 ≥1 行且每行无 `input`/`message`/`answers` 键，`query({since: new Date(0).toISOString()})` 返回行；顺序幂等 — first `applied`、second `idempotent`、effect `calls === 1`、`query({target:'req-dup'}).length === 1` 且两 entry id 相同；并发幂等 — `Promise.all` 两次后 effect `calls === 1`、状态排序 `['applied','idempotent']`、`query({target:'req-race'}).length === 1`；Reader — `status=denied`、`reason='reader-not-whitelisted'`、业务 effect `applied === 0`、entry `result='denied'`/`actorRole='reader'`/`capability='message.write'`；Owner — `status=applied`、`actorRole='owner'`、`capability='account.manage'`、`operation='accounts.update-role'`、`target='user:2'`；export — 导出串不含 `correct horse` 与 `secret-token`；单用户 — `status=applied`、`entry=null`、effect 一次、账本行数不变。
- [x] AC3 落地滞后 ancestry 逐字入档：`46126d787` / `c188bb294` / 主检出 HEAD 的 `%H %ci %s`；主检出 `git merge-base --is-ancestor 46126d787 HEAD` 与 `… c188bb294 HEAD` 均非 0，对 develop 均 0；`git rev-list --left-right --count author...develop` 输出；主检出 `test -f server/modules/auth/tests/shared-instance-audit.test.ts` 非 0。— 读数分两拍：**立案时（Proposal 记录）** 主检出 HEAD `d4f31ef9b`，两条 `merge-base --is-ancestor … HEAD` 均 rc=1、对 develop 均 rc=0，`author...develop` = `2  12`，`test -f` rc=1；**开工时实测（2026-12-18 21:34 +0800）** `46126d7875a53c9ea255d7fc0b9cd04108adff81 2026-12-18 14:44:25 +0800 feat(auth): shared-instance approval and operation ledger (MU-09)`、`c188bb2943dc0d7e0a7d908ee2cb9ecb0aebb1a1 2026-12-18 21:08:33 +0800 tasks: 翻 MU-09 done（driver 机械 fan-in）`、主检出 HEAD `f4caf982257a1e0c57d45f8a983c09000a993e75 2026-12-18 21:34:26 +0800 Merge commit '69ce2f2082a4ff0200ac0cad81d266a029353bfd' into task/gap-ac-533-reader-criterion-test-path`；`merge-base --is-ancestor 46126d787 HEAD` rc=0、`… c188bb294 HEAD` rc=0，对 develop 均 rc=0，`author...develop` = `0  0`，`test -f` rc=0。即：立案时主检出确实落后（非 0），开工前主检出已被 `28537e8f5 Merge branch 'develop' into author`（`21:29:45 +0800`）同步，故开工实测转为 rc=0；两拍读数均逐字记录，不伪造滞后。
- [x] AC4 台账 fail 读数逐字入档：goal store AC-537 最近 evidence `2026-12-18T13:20:33.963Z` / `verdict=fail` / reason 含 `Could not find 'server/modules/auth/tests/shared-instance-audit.test.ts'`，并与 `c188bb294` 的 `2026-12-18 21:08:33 +0800` 比较先后。— 读数：`.quay/gate-events.jsonl` 该拍逐字 `{"item_id":"AC-537","gate":"goal","verdict":"fail","timestamp":"2026-12-18T13:20:33.963Z","payload":{"reason":"acceptance failed (exit 1) — Could not find 'server/modules/auth/tests/shared-instance-audit.test.ts'","evaluationRoot":"/data/home/yale/work/claudecodeui","treeSha":"132ffe40dccac7302c699cd8315b5763c6735644"}}`；`c188bb294` = `2026-12-18 21:08:33 +0800` = `2026-12-18T13:08:33Z`，故 fail 晚于 fan-in **11 分 52.963 秒**。同一 fail 序列 13:10:46.973Z / 13:20:33.963Z / 13:25:09.407Z 均在 fan-in 之后；随后 13:31:09.156Z（tree `4dfaff1056ffa541fd255c8a5d1c4d1983900fcf` = `28537e8f5` 同步 merge 的 tree）与 13:34:20.617Z（tree `ee5eadee1a60212193830a26b85d88dadc3fa9f5` = `69ce2f208` tree）转 `verdict=pass`。goal store AC-537 现 `status=achieved`、`evidence.at=2026-12-18T13:34:20.617Z`、`verdict=pass`、`firstAt=2026-12-18T00:09:27.913Z`。
- [x] AC5 主检出同步状态复核：若开工时 `git -C <主检出> merge-base --is-ancestor c188bb294 HEAD` = 0，则主检出直跑 criterion exit 0 并记录 `payload.treeSha` == `git rev-parse HEAD^{tree}`；若仍落后，逐字记录落后读数并在完成记录写明「主检出同步归 mechanical manager merge，本条不手工改写」，不得伪造 pass。— 读数：开工时主检出 `merge-base --is-ancestor c188bb294 HEAD` rc=0（已同步），按 AC5 前支在**主检出**直跑 criterion：exit 0，`tests 5 / pass 5 / fail 0 / duration_ms 1920.288264`。treeSha 对账：最近 pass evidence `treeSha=ee5eadee1a60212193830a26b85d88dadc3fa9f5` == `git rev-parse 69ce2f2082a4ff0200ac0cad81d266a029353bfd^{tree}`，而 `69ce2f208` 正是该 evidence（`13:34:20.617Z`）时的主检出 HEAD；开工实测主检出 HEAD 已因并发 `gap-ac-533` fan-in 前移到 `f4caf9822`（tree `bb42bc74afcbc48ff3c96c63bfc5b2d21aa0bc6e`，不触碰 auth）。主检出开工前存在与本条无关的 WIP：`package.json` `@yalehwang/plantuml-js ^0.5.1→^0.5.3` 与 `package-lock.json`，criterion 仍 exit 0。主检出同步归 mechanical manager merge，本条未手工改写主检出。
- [x] AC6 机制去重读数入档：`grep -rn "^goal_ac: *AC-537" tasks/*.md` 仅命中 MU-09（status done）；在飞扫描（todo/ready/needs-human）0 命中；并写明与 AC-533 判据文件、MU-10 并发面的关系。— 读数：`grep -rn "^goal_ac: *AC-537" tasks/*.md` 命中两行：`tasks/MU-09.md:16:goal_ac: AC-537`（status done）与 `tasks/gap-ac537-criterion-red-is-main-checkout-landing-lag.md:17:goal_ac: AC-537`（本任务自身，status ready）；即 MU-09 之外无第三方认领者，唯一在飞命中是**本任务自己**（本条即被验收对象，不构成重复认领）。关系：`gap-ac-533-reader-criterion-test-path`（`goal_ac: AC-533`，status done）的 Touches 是 `server/modules/auth/tests/shared-instance-reader.test.ts`，不同 AC、不同判据文件；`MU-10`（`goal_ac: AC-536`，status ready）Touches 含 `server/modules/auth/shared-instance/approval-ledger.ts`（并发面），本条只读该文件、不改实现，独立验收面（AC-537 判据回绿归因），保持 separate。
- [x] AC7 承重面未被本条触碰：`git diff --name-only develop..HEAD` 只含 `tasks/<id>.md`；`git status --porcelain` 与开工快照一致；`git diff --name-only develop...HEAD -- server scripts goals` 为空。— 读数：`git diff --name-only develop..HEAD` = `tasks/gap-ac537-criterion-red-is-main-checkout-landing-lag.md`（唯一交付物，经 `task_write` ABI 提交）；`git diff --name-only develop...HEAD -- server scripts goals` 为空；`server/**`、`scripts/**`、`goals/**` 一个字节未编辑。

## DoD

判据本体在净 develop 树上真的跑过两次并 exit 0（tests 5 / pass 5 / fail 0），账本的 expect 四要素（actor/role/capability/target/result/timestamp 六字段归属、append-only、可查询、不含 secret）各有逐字读数；落地滞后的每条 ancestry 读数都能在任何 checkout 上复现；完成记录明确写出「MU-09 的账本在 develop 上成立；`13:20:33.963Z` 的 fail 是主检出 author 落后 develop 12 提交、测到不含判据文件的树，不是回归」，并给出主检出同步后的复录路径（同步后在主检出重跑 criterion 即转 pass，由 goal driver 复录）。交付物只动 `tasks/<id>.md`，判据/实现/goals 一个字节未动。若净 develop 树判据为红，停手上报为缺陷任务，不得改断言或把环境红写成产品绿。

## 完成记录（verification-only）

- 结论：MU-09 的账本在 develop 上成立；`2026-12-18T13:20:33.963Z` 的 fail 是主检出 author 落后 develop、测到**不含判据文件**的树，不是授权/账本回归。机械铁证：该拍 fail payload `treeSha=132ffe40dccac7302c699cd8315b5763c6735644`（对应 `9d63528b7`，`21:18:49`）与立案时主检出 `d4f31ef9b` 的 tree `3311e1587fce8d59b57ae7b6819b3b73e4abdcac`（`13:25:09.407Z` fail）中 `shared-instance-audit.test.ts` 计数均为 **0**；而同步 merge `28537e8f5` 的 tree `4dfaff1056ffa541fd255c8a5d1c4d1983900fcf` 中计数为 **1**，正是首个 pass（`13:31:09.156Z`）。
- 落地滞后的机械链条：`c188bb294`（MU-09 fan-in）`2026-12-18 21:08:33 +0800` 进 develop；主检出 author 直到 `28537e8f5`（`Merge branch 'develop' into author`，`21:29:45 +0800`）才同步；此后 goal gate 于 `13:31:09.156Z` 与 `13:34:20.617Z` 转 pass，goal AC-537 现为 `achieved`。
- 复录路径：主检出同步后直跑 criterion 即 exit 0（本会话主检出实测 exit 0，tests 5 / pass 5 / fail 0），由 goal driver 复录。
- 主检出同步归 mechanical manager merge；本条未手工改写主检出、未改断言、未把环境红写成产品绿。

该轴仍暗,理由:verification-only 归因任务，只读判据/账本/ancestry，未改动任何源码或模块边界，L_D/L_G 架构轴无可测变更。

## Touches

- tasks/gap-ac537-criterion-red-is-main-checkout-landing-lag.md (self)
- server/modules/auth/tests/shared-instance-audit.test.ts (read-only: criterion body, lands on develop)
- server/modules/auth/tests/shared-instance-approval-ledger.test.ts (read-only: append-only/query/idempotency readings, lands on develop)
- goals/AC-537-授权与操作可追溯的独立账本.md (read-only: criterion/expect source)
- tasks/MU-09.md (read-only: prior claim)
