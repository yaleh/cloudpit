---
id: gap-provider-host-driver-second-cut
title: P1 Provider host driver 第二刀：按 Codex 模板把 agy/codebuddy/dsh 的协议词汇拆出
  driver，最大文件 ≤700（agy/dsh ≤500）
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-host-driver-lifecycle-core
  - gap-provider-runtime-contract-suite
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-provider-host-driver-lifecycle-core`（done）已抽出 `AcpResidentHostDriverCore` 479 行，三组跨 provider 克隆消失，lifecycle contract 16/16；但 agy/codebuddy/dsh 仍是 867/1,164/817 行，400 行目标未达到。`gap-codex-host-driver-seam-split`（done）给出了模板：Codex driver 919→594 行 + 18 个按职责命名的兄弟文件。本条是 ACP 三兄弟的第二刀；无 open 任务认领。

现状：共享状态机已在核里，剩余行是各 provider 的协议词汇——agy 的 model/mode 应用与 update routing；codebuddy 的 team/replay/update routing、unattended turn；dsh 的 config-option、prompt-watchdog、late-reply。它们不是 lifecycle 核该吸收的东西，而是 provider 私有协议适配。

范围：只拆三个 ACP driver；不改核的生命周期语义；不碰 codex/claude；不改 provider 行为；不新增跨 provider 抽象（除非出现第二份同形实现）。

## Plan
1. codebuddy：拆出 team/replay、update routing、unattended turn；driver 只留 facade + 钩子。
2. agy：拆出 model/mode application、update routing、profile/catalog 适配到 `agy/host/` 兄弟文件；driver 只留 facade + 钩子。
3. dsh：拆出 config-option application、prompt-watchdog、late-reply；driver 只留 facade + 钩子。
4. 每个新文件 ≤400 行；driver 对外方法面不变；兼容 barrel 必要时保留。
5. 跑 lifecycle contract、三 provider 测试、typecheck、ratchet、cycle、anti-drift；baseline 按新路径 re-key，只降不升。

## AC
- [x] 第一片单独留证：拆 CodeBuddy 前后各跑三家 runtime contract 与 CodeBuddy 团队事件、回放、unattended turn 专属用例；贴命令与结果。用一个 CodeBuddy 专有事件验证扩展只触及其私有适配器和测试，再推进 agy、dsh。
  - 拆前（同一 worktree、未改动）：`npx tsx --tsconfig server/tsconfig.json --test provider-host-lifecycle-contract.test.ts agy-resident-acp.test.ts codebuddy-contract.test.ts dsh-resident-acp.test.ts` → tests 59 / pass 59 / fail 0。
  - 先拆 CodeBuddy 后单跑：`npx tsx --tsconfig server/tsconfig.json --test codebuddy-contract.test.ts` → tests 26 / pass 26 / fail 0；其中 CodeBuddy 专有臂 `session/load replays inside historyReplay brackets while session/resume does not replay`、`the fake reproduces the ten sessionUpdate kinds in the real envelope`、`a rejected permission leaks into the next turn as CANCELLED with a complete body` 全绿，证明 `historyReplay`/team/unattended 词汇只经 `codebuddy-host-update-router.ts` + `codebuddy-host-team.ts` + `codebuddy-host-unattended-turn.ts` 及其既有测试，agy/dsh driver 未被触及；随后再拆 agy、dsh（各自测试逐片转绿）。
- [x] AC1 **driver 缩小**：agy ≤500、codebuddy ≤700、dsh ≤500 行；贴 before/after 与稳定上限。
  - `wc -l` before → after：agy `867 → 485`（上限 500）；codebuddy `1164 → 696`（上限 700）；dsh `817 → 499`（上限 500）。
- [x] AC2 **新文件不过大**：每个新兄弟文件 ≤400 行；贴清单与行数。
  - `wc -l`：agy-host-model-mode.ts 236；agy-host-update-router.ts 255；codebuddy-host-team.ts 148；codebuddy-host-update-router.ts 260；codebuddy-host-unattended-turn.ts 165；dsh-config-options.ts 175；dsh-host-lifecycle.ts 169；dsh-late-reply.ts 59；dsh-prompt-watchdog.ts 236。全部 ≤260（architecture-ratchet 的 newFileLimit 也满足）。
- [x] AC3 **共同核不被反向侵入**：`AcpResidentHostDriverCore` 仍只含生命周期状态机；三 provider 不再在 driver 内实现 `requireSession`/`pendingLaunchForHost`/`removeTurnLease`；贴 grep 读数。
  - `grep -n "requireSession\|pendingLaunchForHost\|removeTurnLease"` 三个 driver → `none`；`wc -l acp-resident-host-driver-core.ts` → 479，未改；`agy-host-lifecycle-core.test.ts` → tests 3 / pass 3 / fail 0。
- [x] AC4 **契约与行为**：lifecycle contract 16/16、三 provider 测试全绿；`npm run typecheck` exit 0；贴 tests/pass/fail。
  - `provider-host-lifecycle-contract` tests 16 / pass 16 / fail 0；`agy-resident-acp` 11/11；`codebuddy-contract` 26/26；`dsh-resident-acp` 6/6；四文件合计 tests 59 / pass 59 / fail 0。
  - `npm run typecheck` → exit 0（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json 全部通过）。
- [x] AC5 **结构**：`architecture-ratchet`、`server-import-cycle-budget` 全绿；无新目录/文件 SCC；贴读数。
  - `architecture-ratchet.test.ts` → tests 9 / pass 9 / fail 0；lineBudget total=316631 pinned=316631（下调 1168），新文件均 ≤260。
  - `server-import-cycle-budget.test.ts` → tests 16 / pass 16 / fail 0；static+dynamic `sccs=[]`，无新文件/目录 SCC。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-host-driver-second-cut --merge-target develop` → `ANTI-DRIFT OK`。
  - 首轮报 `dsh-host-lifecycle.ts` 未声明 → 经 task_write 补入 Touches（该文件是本刀第 4 个 dsh 兄弟文件，职责为 owner-scoped 进程准入/requestAcp/退出）；复跑 `ANTI-DRIFT OK`。

## DoD
贴出：(a) 三个 driver 的 before/after 行数；(b) 新兄弟文件清单与职责；(c) 核没有被协议代码反向侵入的证据；(d) lifecycle/provider 测试、typecheck、cycle、ratchet 读数；(e) anti-drift。

### 证据
(a) agy 867→485（≤500）；codebuddy 1164→696（≤700）；dsh 817→499（≤500）。
(b) 新兄弟文件与职责：
- `agy/host/agy-host-model-mode.ts` 236：turn 的 set_mode/set_model 应用、live reconfigure、session/new|load 采用的 model/mode 种子、best-effort close。
- `agy/host/agy-host-update-router.ts` 255：client/connection、session/update → 分段 transcript block、turn dispatch、中断接线。
- `codebuddy/host/codebuddy-host-team.ts` 148：teamUpdate/member/spawn 折叠、Agent 容器刷新、SubagentInfo。
- `codebuddy/host/codebuddy-host-update-router.ts` 260：连接通知、replay bracket、live-mode 回读、turn 转发、中断。
- `codebuddy/host/codebuddy-host-unattended-turn.ts` 165：进程自发起 turn 的开启/终结与 host 离去时的 abandon settle。
- `dsh/acp/dsh-config-options.ts` 175：conversation new/resume、configOptions 缓存、set_config_option、close。
- `dsh/acp/dsh-host-lifecycle.ts` 169：owner-scoped startHost 准入、DshAcpHost 构造、requestAcp、live host 查询、process-group stop。
- `dsh/acp/dsh-prompt-watchdog.ts` 236：session/prompt 串行化与 bounded refuse retry、turn settlement、interrupt seam。
- `dsh/acp/dsh-late-reply.ts` 59：live/late block 的 update 路由。
(c) `grep` 三个 driver 的 `requireSession`/`pendingLaunchForHost`/`removeTurnLease` → none；`AcpResidentHostDriverCore` 479 行未改；`agy-host-lifecycle-core` 3/3。
(d) lifecycle contract 16/16；agy 11/11；codebuddy 26/26；dsh 6/6；typecheck exit 0；cycle 16/16（sccs=[]）；ratchet 9/9（lineBudget 316631）。
(e) anti-drift：`ANTI-DRIFT OK`（Touches 已补 `dsh-host-lifecycle.ts`）。
- L_G archguard: cycles=0 files=877 static_edges=3617

## Touches
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/agy/host/agy-host-model-mode.ts (new)
- server/modules/providers/list/agy/host/agy-host-update-router.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-team.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-update-router.ts (new)
- server/modules/providers/list/codebuddy/host/codebuddy-host-unattended-turn.ts (new)
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/list/dsh/acp/dsh-config-options.ts (new)
- server/modules/providers/list/dsh/acp/dsh-host-lifecycle.ts (new)
- server/modules/providers/list/dsh/acp/dsh-prompt-watchdog.ts (new)
- server/modules/providers/list/dsh/acp/dsh-late-reply.ts (new)
- server/modules/providers/tests/provider-host-lifecycle-contract.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-contract.test.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- tasks/gap-provider-host-driver-second-cut.md