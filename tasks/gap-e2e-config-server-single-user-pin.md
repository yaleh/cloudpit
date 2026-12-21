---
id: gap-e2e-config-server-single-user-pin
title: e2e 共享 webServer 缺 SHARED_INSTANCE 逃生闸的诊断（撤回：由
  gap-ac173-criterion-red-is-shared-instance-default-boot-death 承载修复，AC-106
  判据复绿）
status: superseded
labels:
  - gap
  - defect
  - e2e
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-106
---
## 结论：撤回，转由在飞任务承载（2026-12-21T15:34Z）

立案后现场复查（`task-granularity-advice` 当时读到 `peers: []` 之后 60 秒内）发现同机制的修复**已经在飞并被派发**：

- `gap-ac173-criterion-red-is-shared-instance-default-boot-death`，status `ready`，`goal_ac: AC-173`；
- `.quay/worker-dispatch.json` 有它的派发记录（worker pid 1367940，runId `wk-prod-anchor`）；
- worktree 已建：`/data/home/yale/work/claudecodeui-worktrees/gap-ac173-criterion-red-is-shared-instance-default-boot-death`（分支 `task/gap-ac173-criterion-red-is-shared-instance-default-boot-death`）；
- 它的 Proposal 与本任务的诊断逐条一致：同一条 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 栈、同一个 `f1b3e67b4` 默认翻转、同一个 `playwright.config.ts` 共享 `webServer.env` 缺键；Touches 已包含 `playwright.config.ts` 与这条 pin 的静态钉子（`server/modules/auth/tests/e2e-shared-server-single-user.test.ts`）。

为什么不再保留第二份（机制去重，不是症状去重）：两个任务会写同一行 `webServer.env`。本任务原方案把字面量搬进 `scripts/e2e-server-env.mjs` 再 spread 进 env 块，而对方的 AC5 静态钉子按「env 块里**显式写字面量**」读取 `playwright.config.ts` ⇒ 谁后落地都会打红对方的钉子，或在同一位置产生冲突。按本仓「一个写面一个载体」的纪律，本任务撤回；AC-106 的判据真实性由对方落地后成立（goal 门下一轮重跑该判据即翻 pass），无需本任务再改一次同一行。

本任务保留的价值是立案时的**独立诊断与配对读数**（见下两节）：它们确认 AC-106 的**产品行为没有回退**，红完全发生在 harness 的 boot 阶段，且 `SHARED_INSTANCE=0` 下同一条注册命令立即 `1 passed (18.8s)`。这份读数与对方任务（AC-173）的 A/B 相互独立、结论一致，可作为该修复「确实是缺键、不是用例断言」的旁证。

## 诊断（保留为记录）

触发：AC-106 的注册判据 `npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` 在 2026-12-21T15:20:41Z / 15:21:50Z / 15:27:41Z 三次 exit 1，红因不是断言，而是 `Error: Process from config.webServer was not able to start. Exit code: 1`。该 run 的 data-dir `server.stderr.log` 给出原因：

```
Error: [ERROR] SHARED_INSTANCE_SESSION_SECRET_MISSING: shared-instance mode requires an explicit SHARED_INSTANCE_SESSION_SECRET.
    at resolveSharedInstanceSessionSecret …
    at createSharedInstanceServices …
    at mountSharedInstanceRestGate …
    at server/main.ts …
```

根因：`f1b3e67b4 feat(auth): make multi-user the shared-instance default`（ADR-008 §1）把 `SHARED_INSTANCE` 的缺省从单用户翻成多用户（`server/modules/auth/shared-instance/mode.ts` 的 `resolveSharedInstanceMode`：unset/空/未知 ⇒ `enabled: true, source: 'default'`）。同一提交为其它 harness 补了显式逃生闸——`scripts/test.sh:134`、`scripts/server-suite.sh:80` 的 `export SHARED_INSTANCE=0`，`scripts/acceptance-instance.mjs:435` 与 `scripts/session-activity-restart-check.mjs:251/327` 的 `SHARED_INSTANCE: '0'`——但 `playwright.config.ts` 自己那个共享 server `webServer.env` 没补。非语音选择下它的 `cwd` 是 `CONFIG_DIR`（`envFreeServerRoot` 只对语音选择换成无 `.env` 的 shadow 根），本仓 `.env` 里没有 `SHARED_INSTANCE`，于是该键在 server 进程里 unset ⇒ 多用户 ⇒ 缺 secret 即 fail-closed，进程在 bind 端口前退出。

与 AC-106 的关系：**产品行为没有回退**。判据尾变假的红是 harness 起不来；`gap-transcript-follow-on-content-resize`（done、`goal_ac: AC-106`）的落地在 2026-12-19T09:27:16Z 仍是绿（treeSha `68be31d342b53b555b14d49260f37d360abde0b7`），红是 12-21 那次默认翻转之后才出现的。`expect` 字段里「当前必红：`e2e/transcript-follow.spec.ts` 不存在（playwright 报 No tests found）」是 2026-09-21 的旧文，与今天的红因无关。

## 实测读数（立案时，2026-12-21T23:24–23:28+08:00，主检出 `/data/home/yale/work/claudecodeui`，HEAD 799831674）

- `SHARED_INSTANCE=0 npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → exit 0，`1 passed (18.8s)`；`[e2e] boot: both webServers answered at 3812ms`；`[e2e] server=9133 client=16653`。
- `env -u SHARED_INSTANCE npx playwright test e2e/transcript-follow.spec.ts -g "AC-106"` → exit 1，`Error: Process from config.webServer was not able to start. Exit code: 1`；该 run data-dir `~/.cache/quay-e2e-tmp/quay-e2e-ngiwuV/server.stderr.log` 即上面的 `SHARED_INSTANCE_SESSION_SECRET_MISSING` 栈。
- driver 侧同窗口读数：AC-106 15:20:41Z / 15:21:50Z / 15:27:41Z 三次 `fail`；AC-173 15:20:30Z / 15:21:53Z 同形。
- 最后一次 AC-106 绿：2026-12-19T09:27:16Z `pass`。AC-107 最后一次绿同为 2026-12-19T09:33:48Z。
- blast radius 旁证：盘上 7 个 2026-12-21 23:20–23:28 的 data-dir 都带同一条 stderr。

## Touches

- tasks/gap-e2e-config-server-single-user-pin.md

（立案时曾声明 `playwright.config.ts`、`scripts/e2e-server-env.mjs (new)`、`scripts/e2e-server-env.test.mjs (new)`；撤回后本任务不产生任何代码变更，写面全部让给在飞任务。）

## ADR-007 暗轴记录

该轴仍暗,理由:本任务已撤回、不再产生代码变更，不新增包/目录/依赖边，L_D 与 L_G 读数不受影响。
