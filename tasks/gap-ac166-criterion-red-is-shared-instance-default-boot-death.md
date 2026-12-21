---
id: gap-ac166-criterion-red-is-shared-instance-default-boot-death
title: AC-166
  判据红是进程测试自起服务器继承共享实例默认在多用户模式下启动即死（SHARED_INSTANCE_SESSION_SECRET_MISSING，exit
  1）：bootServer 显式钉 SHARED_INSTANCE=0 并清掉继承键，四腿断言逐字不动
status: ready
labels:
  - gap
  - defect
  - test-harness
  - shared-instance
  - auth
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-166
---
## Proposal

AC-166 台账 status=achieved（2026-09-27T11:36:34.373Z goal-driver "I2: criterion pass"），但其判据已在 2026-12-21T20:08:01.115Z 记 verdict=fail、exit 1。本轮（2026-12-22）在净检出（/data/home/yale/work/claudecodeui，author 分支，`git status` clean）上直接复跑判据命令 `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-server-restart.test.ts`：exit 1，失败落在 `bootServer` 的 `/health` 等待（`server/modules/session-hosts/tests/resident-server-restart.test.ts:652`，由 `boot()` :982 与主用例 :995 调用），四条腿一条断言都没跑。子进程日志逐字含：

```
Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.
  at resolveSharedInstanceSessionSecret (server/modules/auth/shared-instance-rest-wiring.ts:106:17)
  at createSharedInstanceServices (server/modules/auth/shared-instance-rest-wiring.ts:139:25)
  at mountSharedInstanceRestGate (server/modules/auth/shared-instance-rest-wiring.ts:178:20)
  at mountHttpRoutes (server/http-routes-wiring.ts:155:24)
  at <anonymous> (server/main.ts:415:20)
  ...
  Node.js v24.21.0
```

机制：f1b3e67b4「feat(auth): make multi-user the shared-instance default」（2026-12-21 22:06:31 +0800）把 `server/modules/auth/shared-instance/mode.ts` 改成 未设/空白/未知 `SHARED_INSTANCE` ⇒ ENABLED（multi-user 默认），单用户成为必须显式点名的逃生开关（`0`/`false`）。`resident-server-restart.test.ts` 的 `bootServer`（同文件 :566-661）拷贝 `process.env` 后只删除 `DATABASE_PATH/HOST/SERVER_PORT/JWT_SECRET/ANTHROPIC_*/CLAUDE_RESIDENT_BUDGET_MS` 这一固定列表（:577-589），从不删除也不设置 `SHARED_INSTANCE`/`SHARED_INSTANCE_SESSION_SECRET`；gate 的进程环境里该键未设 ⇒ 子进程按新默认解析成 multi-user，既没有 secret 也没有（临时库里）active Owner，于是在绑定端口前 exit 1，`/health` 从未应答。

为什么之前 achieved 的修复没撑住：这不是四条腿断言本身回归，也不是 2026-09 那次落地的四个 leg 写错了；是判据的**前置**——自起服务器能否起来——在它落地两个多月后被另一个默认翻转改变。测试写于默认尚为单用户时，环境清理列表按当时的继承面勾选；新默认让「未设 = multi-user」成为 shipped 行为，旧 harness 的省略从无害变成启动即死。这正是台账 achieved 与「判据当前为真」之间的缝。

修法（只动测试自己的自起服务器工装）：在 `bootServer` 的环境清理列表加入 `SHARED_INSTANCE` 与 `SHARED_INSTANCE_SESSION_SECRET`（清掉 ambient 继承），再在 `Object.assign(env, {...})` 里写死字面量 `SHARED_INSTANCE: '0'`，让这个自起服务器显式走单用户逃生模式——这与测试本身依赖的 legacy JWT 路径（`mintToken` → `scripts/mint-token.mjs`、`authenticateToken`）一致。判据命令、四条腿断言、预算守卫与 `cloudpit-session-` scope 前缀读数一个字不改。

依据：同族 done 任务 `gap-ac182-criterion-red-is-shared-instance-default-boot-death`（改 `activity-heartbeat.process.test.ts`）与 `gap-ac173-criterion-red-is-shared-instance-default-boot-death`（改 `playwright.config.ts`）已把这一机制用同一修法修好，并明确记录本文件属别的 AC、不在它们范围。本任务就是那个缺失的 AC-166 面。

<!-- dedup-ref -->
粒度：`task-granularity-advice --touches server/modules/session-hosts/tests/resident-server-restart.test.ts --json` ⇒ `peers: []`、`mentions: []`；无合并候选。与上面两个 done 任务文件不同、互不覆盖，kept separate（独立判据/独立验收）。

## AC

- [x] AC1 复现（修复前，净检出）：在未改动的树上跑 `npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-server-restart.test.ts` ⇒ 非零退出（exit 1）；子进程 stderr 含 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 且栈起点为 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`；`/health` 从未应答。记录退出码、日志路径与 stderr 片段。
- [x] AC2 修复面窄且显式：`server/modules/session-hosts/tests/resident-server-restart.test.ts` 的 `bootServer` 环境清理列表含 `SHARED_INSTANCE` 与 `SHARED_INSTANCE_SESSION_SECRET`，且 `Object.assign(env, {...})` 以字面量 `SHARED_INSTANCE: '0'` 赋值为单用户逃生模式；文件内不存在从 `process.env` 透传 `SHARED_INSTANCE` 的赋值。用精确 grep 读出这几处。
- [x] AC3 修复后判据绿（四腿）：在修复树上重跑同一判据命令（无任何额外 env 前缀，命令与 AC-166 的 `criterion` 逐字一致）⇒ exit 0，`tests 5 / pass 5 / fail 0`；日志出现 `server-boot pid=… port=…`（端口 ≠ 3001）、`shutdown-close … closeReason=server-shutdown`、SIGKILL 腿的 `stdin EOF` 或 `Swept <n> orphaned Claude session scope(s)` 之一、重启后宿主读到的 not-running reason，以及下一次 `chat.send` 的新 pid。记录命令、退出码与关键日志行。
- [x] AC4 钉子 load-bearing（假形态必须红）：临时移除 `SHARED_INSTANCE: '0'` 这一行、且不在继承环境里提供该键，重跑同一判据命令必须重新非零退出并重新出现 `SHARED_INSTANCE_SESSION_SECRET_MISSING`；恢复该行后回到 AC3 的绿。记录移除版的退出码与 stderr 片段。
- [x] AC5 不扩面 + 类型门：`git diff --stat <merge-base>` 只命中 Touches 列出的文件；`npm run typecheck` exit 0；判据命令字符串与 `goals/AC-166-服务停止或被杀后不留常驻进程-重启后会话仍是常驻-显示已随重启关闭-下一次发送重新拉起.md` 的 `criterion` 逐字一致。记录 `git diff --stat` 与 typecheck 退出码。

## DoD

AC-166 的判据命令在合并树上通过（`pass 5`、`fail 0`），四条腿都真的跑起来并断言成真：SIGTERM 后常驻进程退出且 closeReason=server-shutdown；SIGKILL 后残留由下一次启动清扫（或 stdin EOF 退出）；重启后会话仍 resident 且宿主读到未运行及重启原因；下一次 chat.send 拉起新 pid。自起服务器的启动不再取决于 ambient 是否设了 `SHARED_INSTANCE`，而是显式单用户逃生；删掉该行会让判据重新在引导处红（假形态已实测）。没有修改任何四条腿断言、预算守卫常量、scope 前缀或 `server/index.ts` 生产路径。

## Touches

- tasks/gap-ac166-criterion-red-is-shared-instance-default-boot-death.md
- server/modules/session-hosts/tests/resident-server-restart.test.ts

## Evidence

（立案前本轮实测，2026-12-22；绿臂是执行者的 DoD，不在此记绿）
- 台账读数：AC-166 status=achieved（2026-09-27T11:36:34.373Z，"I2: criterion pass"），evidence at 2026-12-21T20:08:01.115Z verdict=fail、exit 1；lastProgressAt 同时间。
- 直接复跑（本轮，净检出）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-server-restart.test.ts` ⇒ exit 1，`tests 5 / pass 4 / fail 1`，主用例 25187.8ms 后超时。`/health` 25s 未应答；日志（临时目录 `server-*.log`）尾部逐字为 `SHARED_INSTANCE_SESSION_SECRET_MISSING`，栈 `resolveSharedInstanceSessionSecret ← createSharedInstanceServices ← mountSharedInstanceRestGate ← mountHttpRoutes ← server/main.ts`，随后 `Node.js v24.21.0` 退出。
- 代码：`server/modules/auth/shared-instance/mode.ts` 的 `resolveSharedInstanceMode`：`DISABLING_VALUES = ['0','false']`，其余（含未设）⇒ `{enabled:true, source:'default'}`；`resident-server-restart.test.ts:577-589` 删除列表不含 `SHARED_INSTANCE`/`SHARED_INSTANCE_SESSION_SECRET`；:590-600 `Object.assign` 未写 `SHARED_INSTANCE`。
- 历史：`git log` 显示测试最近改动为 2026-12-21（`be5afbd48` 等），默认翻转为 `f1b3e67b4`（2026-12-21 22:06:31 +0800）；测试 2026-09-27 曾 criterion pass，故本轮是默认翻转引入的引导死，不是四条腿断言回归。
- 粒度：`task-granularity-advice --touches server/modules/session-hosts/tests/resident-server-restart.test.ts --json` ⇒ `peers: []`、`mentions: []`。

## Verification（执行者实测，2026-12-22，隔离 worktree）

隔离 worktree：`/data/home/yale/work/claudecodeui-worktrees/gap-ac166-criterion-red-is-shared-instance-default-boot-death`，分支 `task/gap-ac166-criterion-red-is-shared-instance-default-boot-death`，fork-point develop=`4dca1d8ba`。判据命令在 worktree 根逐字执行，无任何额外 env 前缀。ambient `SHARED_INSTANCE` 未设（`env | grep -i shared_instance` 空）。

- AC1 红（修复前）：exit 1；日志 `/tmp/ac166-ac1-repro.log`；`ℹ tests 5 / ℹ pass 4 / ℹ fail 1`，主用例 25193.8ms；`Error: The server on port 28183 never answered /health within 25000ms.`；子进程 stderr 逐字含 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.`，栈 `resolveSharedInstanceSessionSecret (server/modules/auth/shared-instance-rest-wiring.ts:106:17) ← createSharedInstanceServices (:139) ← mountSharedInstanceRestGate (:178) ← mountHttpRoutes (server/http-routes-wiring.ts:155) ← server/main.ts:415 ← server/index.ts:18`，`Node.js v24.21.0`。
- AC2 精确 grep（修复后）：`grep -n SHARED_INSTANCE <file>` ⇒ `582: 'SHARED_INSTANCE',`、`583: 'SHARED_INSTANCE_SESSION_SECRET',`、`601: SHARED_INSTANCE: '0',`（均在 `bootServer`）；`grep -nE 'process\.env\.SHARED_INSTANCE|env\.SHARED_INSTANCE\s*=' <file>` ⇒ `NONE`（无透传赋值）。
- AC3 绿（修复树，已提交 `d80599c7f`）：exit 0，`ℹ tests 5 / ℹ pass 5 / ℹ fail 0`，日志 `/tmp/ac166-ac3-final.log` 与首绿 `/tmp/ac166-ac3-green.log`。关键行：`server-boot pid=3343804 port=21533 log=/tmp/resident-server-restart-VhCfz7/server-21533.log`（端口 ≠ 3001）；`sigterm resident-pid=3421311 alive-before=true gone-after-ms=805 closeReason=server-shutdown`；SIGKILL 腿 `sigkill-residue pid=3521729 alive-at-next-boot=false` + `sigkill-reaped pid=3521729 alive-after-sweep=false`，且 `sigkill-residue-reaper concurrent-boot (swept=0: a concurrent boot's host-wide sweep raced ahead)` / 首绿 `sigkill-residue-reaper this-boot swept=1`；`scopes pattern=cloudpit-session-3427985-* output=""`；`sessions stopped lifecycle_mode=resident running=false reason="No resident host is running for this session; the last server stop or restart dropped it."`；`restart old-pid=3421311 new-pid=3682864 distinct=true alive=true running=true`；`budget-ms=240000 elapsed-ms` 读数在预算内。
- AC4 假形态（临时移除 `SHARED_INSTANCE: '0'` 及其注释、不在继承环境提供该键）：exit 1，`ℹ pass 4 / ℹ fail 1`，stderr 逐字重现 `Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING`（日志 `/tmp/ac166-ac4-removal.log`）；恢复该行后 AC3 复绿。
- AC5 不扩面：`git merge-base HEAD develop`=`4dca1d8ba466cbe1d30de70cc816311ae1401007`；`git diff --stat` ⇒ `server/modules/session-hosts/tests/resident-server-restart.test.ts | 6 ++++++`（仅 Touches 之一；任务文件由 `task_write` 单独提交）。`npm run typecheck`（tsc ×3）exit 0（日志 `/tmp/ac166-typecheck.log`）。判据字符串与 `goals/AC-166-…md` 的 `criterion`（折行拼接）逐字一致：`npx tsx --tsconfig server/tsconfig.json --test server/modules/session-hosts/tests/resident-server-restart.test.ts`。
- 未改：四条腿断言、预算守卫常量（`budget-ms=240000`）、`cloudpit-session-` scope 前缀、`server/index.ts` 生产路径。
- 合入 develop 无冲突（merge commit `8d5b0042e`）；`anti-drift-touches-check --merge-target develop` ⇒ exit 0，`1 actual file(s), all within declared Touches (2 glob(s))`。
- `registry-bare-filename-scan.js --check --root <worktree>` ⇒ exit 1，`RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`：本仓 `plugin/scripts/` 只有 `runner-static-gate.ts`，缺 quay 的 `quay-deliver.ts` carrier 与该 sample，属仓形不匹配的既有读数（净 develop 树同红），不是本改动引入的 bare-pin；按既有结论记 not-applicable，未新建 carrier（那会越出 Touches）。
- 能力/验证命令：`worker-driver --verify-run` ⇒ `classification: not-evaluated, reason: no-scoped-command-declared`（本任务无 scoped gate，fan-in 直跑全量 suite）。
- 该轴仍暗,理由:本轮只改测试自起服务器的环境清理列表与一个字面量 SHARED_INSTANCE: '0'，server/ 层与依赖边未动，无新 L_D/L_G 读数。
