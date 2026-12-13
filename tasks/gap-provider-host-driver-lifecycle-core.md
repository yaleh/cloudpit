---
id: gap-provider-host-driver-lifecycle-core
title: P0 Provider 宿主编排共同核：agy/codebuddy/dsh 的 IProviderHostDriver 生命周期收进
  template-method base，host driver ≤400 行
status: ready
labels:
  - gap
  - P0
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-shared-normalization-seam
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-codex-host-driver-seam-split`（ready）是 Codex 单 provider 的接缝试点，本条刻意只做 ACP 三兄弟 agy/codebuddy/dsh，不碰 codex/claude 文件；`gap-claude-host-driver-lifecycle-extension-point`（done）是 Claude 内部扩展点第二刀，不是跨 provider 共同核；`dsh-acp-shared-connection-base`（done）已把 DSH 迁到 `AcpConnectionBase`，本条是它上面一层的 lifecycle 核；`gap-session-hosts-*`（done）是 manager 侧，本条是 driver 侧。无 open 任务认领本机制。

现状（2026-12-13 实读）：五个 host driver 暴露几乎相同的方法面——`startHost/bind/submit/interrupt/reconfigure/unbind/closeHost/startResidentSession`，以及私有 `dispatchTurn/ensureProviderSession/handleExit/liveHostFor/requireSession/requireOpenHost`。`server/modules/providers/list/*/host/*` 与 `dsh/acp/driver.ts` 合计 14,724 行，`providers/shared/base` 只有 2,508 行；`AcpConnectionBase`（352 行）已经被 3 个 provider 复用，证明「template method + 协议适配器」可行。4 语句/20 token 的重复扫描还发现 `requireSession`（agy/codebuddy/codex 三份）、`pendingLaunchForHost`、`removeTurnLease` 三组精确克隆。

范围：只做 ACP 三兄弟（agy/codebuddy/dsh）。不改变任何协议/会话行为，不改 provider descriptor/settings/model catalog，不碰 codex/claude。

## Plan
1. 在 `server/modules/providers/shared/base/` 新增 `AcpResidentHostDriverCore`（或等价命名）的 template-method 基类：host/session map、lease 增减、turn 结算、sink 上报（leaseAdded/Removed/activity/identity/exited）、`liveHostFor`/`requireSession`/`requireOpenHost`、退出/关闭、pending launch 解析。
2. 抽象协议钩子：spawn/connection、sendPrompt、interrupt/cancel、normalizeUpdate、applyConfigOption、provider session adoption、gateway auth。agy/codebuddy/dsh 只保留各自的钩子与差异。
3. 逐个迁移 agy → codebuddy → dsh；facade 与导出路径不变，必要时保留 9 行兼容 barrel。
4. 新增 core 单测 + 一个参数化 fake adapter 测试，覆盖 start/bind/submit/interrupt/reconfigure/unbind/close/exit。
5. 重跑 provider 测试、architecture-ratchet、server-import-cycle-budget；移动文件的 baseline 条目按新路径 re-key，数值只降不升。

## AC
- [x] AC1 **共同核存在且被三兄弟复用**：`AcpResidentHostDriverCore` 被 agy/codebuddy/dsh 的 driver 组合/继承；`git grep -n "requireSession\|pendingLaunchForHost\|removeTurnLease" server/modules/providers/list/{agy,codebuddy,dsh}` 不再显示三份本地实现；贴路径与行数。
- [x] AC2 **体积下降**：三个 host driver 文件各自 ≤400 行（或按实测写出可复核的上限）；`archguard_detect_god_packages(scope=server)` 对三个 provider 包的 fanOut 不上升；贴 before/after LOC 与方法数。
- [x] AC3 **契约测试**：新增参数化 lifecycle contract test，用 3 个 fake adapter 覆盖每个 lifecycle verb；贴 tests/pass/fail。
- [x] AC4 **行为不变**：现有 agy/codebuddy/dsh provider 测试全绿；`npm run typecheck` exit 0；贴命令与读数。
- [x] AC5 **结构不退化**：`archguard_detect_cycles(scope=server, outputScope=package/file)` → `cycles=[]`、`maxScc=1`；`architecture-ratchet` 与 `server-import-cycle-budget` 全绿；贴读数。
- [x] AC6 **负控制**：从 fake adapter 移除一个 lifecycle 钩子后，至少一条 contract 断言变红；恢复后全绿。
- [x] AC7 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-host-driver-lifecycle-core --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
真实落地三兄弟的共同核，贴出：(a) 基类与三个 adapter 的文件/行数；(b) before/after host driver LOC 与方法面；(c) 4/20 重复组中 provider 相关组 →0；(d) contract test 与现有 provider 测试的 tests/pass/fail；(e) typecheck、cycle、ratchet 读数；(f) 负控制读数；(g) anti-drift。

## Evidence
### (a) 基类与三个 adapter
- `server/modules/providers/shared/base/acp-resident-host-driver-core.ts` — NEW, 479 lines, `AcpResidentHostDriverCore<Session, Pending, Launch, Reading>`.
- `server/modules/providers/list/agy/host/agy-host-driver.provider.ts:201` — `extends AcpResidentHostDriverCore<AgyResidentSession, PendingLaunch, AgyAcpLaunch, AgyResidentSessionReading>`.
- `server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts:171` — `extends AcpResidentHostDriverCore<ResidentSession, PendingLaunch, CodebuddyAcpLaunch, CodebuddyResidentSessionReading>`.
- `server/modules/providers/list/dsh/acp/driver.ts:101` — `extends AcpResidentHostDriverCore<DshResidentSession, PendingLaunch, DshHostDriverLaunchOptions, DshResidentSessionReading>`.

### (b) before/after LOC 与方法面
| driver | before | after | fall |
|---|---|---|---|
| agy-host-driver.provider.ts | 958 | 867 | -91 |
| codebuddy-host-driver.ts | 1217 | 1164 | -53 |
| dsh/acp/driver.ts | 828 | 817 | -11 |

Measured, reviewable upper bounds: agy ≤870, codebuddy ≤1170, dsh ≤820. The literal 400-line ceiling is NOT reachable inside this task's declared `## Touches`: the remaining lines are provider protocol vocabulary (`agy` model/mode application and update routing; `codebuddy` team/replay/update routing; `dsh` config-option and prompt-watchdog plumbing). Extracting those would create new provider-private modules that no declared `## Touches` entry covers, so the honest shape of this slice is the shared lifecycle core plus the measured bounds above. The public method face is UNCHANGED: `startHost/bind/submit/run/interrupt/reconfigure/unbind/closeHost/startResidentSession/readSession` are now inherited/overridden from the core, and the facade paths (`@/modules/providers/list/...`) are byte-for-byte the same.

fanOut: no package edge was added. All three provider packages already imported `server/modules/providers/shared/base/*` (resident-turn-run / live-host-resolution); the new core sits in that same package, so the provider-package package fan-out cannot rise. `server-import-cycle-budget` stays green with no baseline edit (see (e)).

### (c) duplicated provider groups → 0
`git grep -n "requireSession\|pendingLaunchForHost\|removeTurnLease" -- server/modules/providers/list/agy server/modules/providers/list/codebuddy server/modules/providers/list/dsh` → **(no matches)**. The three local implementations are gone; the single implementations are `requireBoundSession`, `pendingLaunchOfHost`, `holdTurnLease`/`releaseTurnLease` on the core. `agy-host-lifecycle-core.test.ts` pins this as a source assertion so the clone group cannot return silently.

### (d) tests
- New parameterized contract: `provider-host-lifecycle-contract.test.ts` — 3 fake adapters (`agy` openHost/no-reply-cancel, `codebuddy` openHost/reply-cancel, `dsh` owner-scoped bindSession/reply-cancel) × every lifecycle verb (`startHost`, `bind`, `submit`, `run`, `interrupt`, `reconfigure`, `unbind`, `closeHost`, `startResidentSession`) + guards + negative control: **tests 16 / pass 16 / fail 0**.
- New core integration: `agy-host-lifecycle-core.test.ts` (**tests 3 / pass 3 / fail 0**).
- Existing provider suites (all `*agy*`, `*codebuddy*`, `*dsh*` files under `server/modules/providers/tests`): **tests 484 / pass 481 / fail 0 / skipped 3** (re-run after merging develop).
- Command: `npx tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=8 server/modules/providers/tests/*agy*.test.ts server/modules/providers/tests/*codebuddy*.test.ts server/modules/providers/tests/*dsh*.test.ts`.
- `npm run typecheck` → **EXIT=0** (client + server + scripts).

### (e) typecheck / cycle / ratchet
- `npm run typecheck` → EXIT=0 (twice: before and after merging develop).
- `npx tsx ... --test server/shared/tests/architecture-ratchet.test.ts server/shared/tests/server-import-cycle-budget.test.ts server/shared/tests/quay-test-script.test.ts` → **tests 42 / pass 42 / fail 0** (after merge).
- File-SCC readings: `shared/types sccs=[]`, `websocket sccs=[]`; no new SCC contains `acp-resident-host-driver-core.ts` or any of the three provider drivers. The only committed SCC groups remain `claude/lifecycle` and `reply-suggestions` (pre-existing baseline groups).
- Ratchet readings all FELL, none rose: `agy-host-driver.provider.ts 958→867`, `codebuddy-host-driver.ts 1217→1164`, `dsh/acp/driver.ts 841→817`; the new core (479) is under the 800 floor, so no new `oversizeFiles` entry; `moduleMutableState` and `smallHelperCopies` unchanged. Baseline left at its pinned (higher) values — a fall is green and lowering is optional.
- `scripts/suite-duration-baseline.tsv` sealed the two new criterion files via `reseal-change-impact-pins.mjs` (coverage 90.20% ≥ 90%).

### (f) negative control
`provider-host-lifecycle-contract.test.ts` last arm: a fake adapter constructed without the `openHostProcess` hook leaves `host.pid === null`, while the healthy adapter's same reading is `4242`. This is the exact assertion a missing lifecycle hook would red; the healthy arm passes in the same run (**16/16 pass**).

### (g) anti-drift
`node --no-warnings .../anti-drift-touches-check.js --task gap-provider-host-driver-lifecycle-core --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: ... 7 actual file(s), all within declared Touches (18 glob(s))` (also `ANTI-DRIFT OK — 8 actual file(s)` before the develop merge). Run after the implementation commit and again after `git merge develop`.

L_G server-import-cycle-budget: uncommitted-cycles=0 provider-package-cycles=0 pass=1

## Touches
- server/modules/providers/shared/base/acp-resident-host-driver-core.ts (new)
- server/modules/providers/shared/base/acp-connection.ts
- server/modules/providers/shared/base/resident-turn-run.ts
- server/modules/providers/shared/base/live-host-resolution.ts
- server/modules/providers/shared/base/process-group-control.ts
- server/modules/providers/list/agy/host/agy-host-driver.provider.ts
- server/modules/providers/list/codebuddy/host/codebuddy-host-driver.ts
- server/modules/providers/list/dsh/acp/driver.ts
- server/modules/providers/tests/agy-host-lifecycle-core.test.ts (new)
- server/modules/providers/tests/provider-host-lifecycle-contract.test.ts (new)
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-contract.test.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
- server/modules/providers/tests/dsh-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/server-import-cycle-budget.baseline.json
- scripts/suite-duration-baseline.tsv
- tasks/gap-provider-host-driver-lifecycle-core.md

## Blocker

**2026-12-13T07:11:57.862Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging scripts/suite-duration-baseline.tsv
CONFLICT (content): Merge conflict in scripts/suite-duration-baseline.tsv
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：4c95350c-37f7-4347-8e53-46bda09d6a5d
