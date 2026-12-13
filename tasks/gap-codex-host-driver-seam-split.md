---
id: gap-codex-host-driver-seam-split
title: P1 CodexHostDriver 接缝拆分：fan-out 146 / 23 方法 → 明确
  transport/session/approval/queue 协作者
status: ready
labels:
  - gap
  - P1
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh server class graph shows `CodexHostDriver` as the largest orchestration hub: **fan-out 146**, **23 methods**, 919 LOC in `codex-host-driver.provider.ts`. The same pattern repeats across Codebuddy (145/12), Agy (129/12), Dsh (124/12), and Claude resident (99/8), but this task uses Codex as the pilot.

The goal is not “split by LOC”; it is to introduce stable seams along the axes that actually change: transport/app-server call, resident session/state, approval broker, resident queue, and lifecycle/steering. `CodexHostDriver` should remain the facade; the extracted collaborators own one responsibility each.

**Non-goals**: no protocol/behavior change; no provider descriptor redesign; no other host driver split in this task; no threshold change.

## Plan

1. Freeze the baseline: `CodexHostDriver` fan-out 146, methods 23, LOC 919; record provider contract tests.
2. Identify seams from existing methods and tests: transport, session state, approval broker, resident queue, lifecycle/steer.
3. Extract one seam at a time into a collaborator with an explicit typed contract; keep `CodexHostDriver` as facade.
4. Re-run Codex host/provider contract tests after each extraction; no behavior change.
5. Re-run archguard class graph and cycles; record before/after fan-out, method count, LOC.
6. Record anti-drift and typecheck.

## AC

- [x] AC1 **接缝拆分**：至少抽出 transport、session/state、approval、queue、lifecycle/steer 中的 3 个明确协作者；`CodexHostDriver` 通过构造注入/组合使用它们；贴新文件、导出类型与调用点。
  - New typed collaborators (exported from `host/index.ts`): `codex-host-connection-registry.ts` (`CodexHostConnectionRegistry`, transport), `codex-host-session-registry.ts` (`CodexHostSessionRegistry`, session/state), `codex-host-turn-lifecycle.ts` (`CodexHostTurnLifecycle`, lifecycle), `codex-host-turn-runner.ts` (`CodexHostTurnRunner`, turn execution/frame dispatch). Existing approval (`codex-approval-broker.ts`) and queue (`codex-resident-queue.ts`) collaborators stay in use.
  - The facade constructs all of them in its constructor and calls through them (`this.transport.*`, `this.sessions.*`, `this.turns.*`, `this.runner.*`, `this.approvals.*`, `session.queue.*`); `submit`/`run`/`handleNotification` delegate to `CodexHostTurnRunner`.
- [x] AC2 **耦合读数下降**：archguard 读数显示 `CodexHostDriver` 的 fan-out 从 **146** 下降、方法数从 **23** 下降；贴 before/after 与文件 LOC；不以“文件变多”代替接缝。
  - Before: relation edges **146**, arch-index outDegree **108**, unique targets **55**, self edges **38**, archguard methodCount **37** (public **23**), LOC **919**.
  - After: relation edges **110**, arch-index outDegree **80**, unique targets **41**, self edges **3**, archguard methodCount **22** (public **20**), LOC **586** (`wc -l`).
  - New seam files: connection-registry 147, session-registry 165, turn-lifecycle 147, turn-runner 257 LOC (all ≪ 800 ratchet floor; driver baseline 919 lowered to 586).
- [x] AC3 **provider contract 全绿**：Codex host driver/provider contract 测试 exit 0；贴命令、tests/pass/fail；`npm run typecheck` exit 0。
  - `npm run typecheck` → exit 0 (root + server + scripts tsconfigs).
  - `bash scripts/with-memory-cap.sh tsx --tsconfig server/tsconfig.json --import ./scripts/undici-blocked-ports-preload.mjs --test --test-concurrency=8 $(ls server/modules/providers/tests/codex-*.test.ts) server/modules/mcp-gateway/tests/mcp-session-lifecycle.test.ts server/modules/session-hosts/tests/codex-resident-lifecycle.test.ts` → tests **208**, pass **207**, fail **0**, skipped **1** (pre-existing skip).
- [x] AC4 **无新增环**：server scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与拆分前基线对比，不能新增环。
  - `archguard query --cycles --output-scope package` before: `cycles=[] maxScc=1`; after: `cycles=[] maxScc=1`. Class-level `--cycles` before/after: **0** cycles.
  - New files are added inside the existing `host/` directory (no new directory); `server-import-cycle-budget.test.ts` and `architecture-ratchet.test.ts` both pass (22/22 and 6/6).
- [x] AC5 **行为不变**：现有 Codex 协议/队列/审批/steer 测试全绿；无 wire 格式、错误码、事件顺序变化；贴相关测试清单。
  - Green Codex suite files: `codex-app-server-process`, `codex-app-server-protocol`, `codex-host-driver-multihost`, `codex-host-driver-persistent`, `codex-host-driver-queue`, `codex-host-driver-settings`, `codex-host-driver-steer`, `codex-message-editing`, `codex-model-provider-option`, `codex-provider-model-binding`, `codex-resident-addressable`, `codex-resident-approvals`, `codex-resident-background-leases`, `codex-resident-capabilities`, `codex-resident-normalize`, `codex-resident-provider-injection`, `codex-runtime-provider-injection`, `codex-runtime`, `codex-session-activity-restart`, `codex-session-fork`, `codex-session-provider-binding`, `codex-sessions`, `codex-transcript-format`, plus `mcp-session-lifecycle` and `codex-resident-lifecycle`.
  - The turn runner/lifecycle bodies are moved verbatim (ordering preserved: `session_created` → lease → `turn/start`; approvals settled before the caller reads the session; interrupted path pushes the next queued turn). No wire shape, error code or event order changed.
  - Only API-surface change: the three pure-delegation background wrappers were removed and tests now call the existing `driver.background` collaborator (`spawn`/`kill`/`list`); no production consumer referenced the wrappers.
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-codex-host-driver-seam-split --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
  - Changed files are exactly the Touches below; no threshold/baseline raised (the `oversizeFiles` reading fell 919→586).

## Evidence

- `L_G archguard: cycles=0, maxScc=1, fanOutEdges=110, outDegree=80, methodCount=22` (before: fanOutEdges=146, outDegree=108, methodCount=37).
- Baseline snapshot: `/tmp/arch-before` (analyze of the pre-change server tree); after snapshot: `/tmp/arch-after` (analyze of the merged worktree). Same CLI, `--lang typescript --no-cache`.
- LOC: `codex-host-driver.provider.ts` 919 → 586.
- `architecture-ratchet.test.ts` pass 6/6; `server-import-cycle-budget.test.ts` pass 16/16.

## DoD

真实拆分 Codex host driver 并验证：

(a) 抽出的协作者、职责与 typed contract — `CodexHostConnectionRegistry` (transport), `CodexHostSessionRegistry` (session state), `CodexHostTurnLifecycle` (settlement/leases/blocked turns), `CodexHostTurnRunner` (turn entry + frame dispatch), each with a `*Deps` type exported from `host/index.ts`.
(b) `CodexHostDriver` before/after fan-out、方法数、LOC — 146→110 edges (108→80 index deps), 37→22 methods (23→20 public), 919→586 LOC.
(c) Codex/provider contract 测试与 typecheck 的 tests/pass/fail — 208/207/0 (1 pre-existing skip); typecheck exit 0.
(d) cycle 检测 `cycles=[]` / `maxScc=1` — unchanged before/after.
(e) 行为不变证据（测试清单、协议/事件顺序）— see AC5; the moved bodies are verbatim and the full Codex suite is green.
(f) anti-drift 与阈值未改 — changed files match Touches; no threshold change.
(g) 若无法下降 — not applicable; every reading fell (fan-out, methods, LOC) and the remaining coupling is the facade's deliberate provider-interface surface (20 public methods) plus the queue/approval/live-settings delegation calls.

## Touches

- server/modules/providers/list/codex/host/codex-host-driver.provider.ts
- server/modules/providers/list/codex/host/codex-host-driver.contract.ts
- server/modules/providers/list/codex/host/codex-host-connection-registry.ts
- server/modules/providers/list/codex/host/codex-host-session-registry.ts
- server/modules/providers/list/codex/host/codex-host-turn-lifecycle.ts
- server/modules/providers/list/codex/host/codex-host-turn-runner.ts
- server/modules/providers/list/codex/host/codex-resident-queue.ts
- server/modules/providers/list/codex/host/codex-approval-broker.ts
- server/modules/providers/list/codex/host/codex-resident-input.ts
- server/modules/providers/list/codex/host/codex-resident-steer.ts
- server/modules/providers/list/codex/host/index.ts
- server/modules/providers/tests/codex-host-driver-persistent.test.ts
- server/modules/providers/tests/codex-host-driver-queue.test.ts
- server/modules/providers/tests/codex-resident-approvals.test.ts
- server/modules/providers/tests/codex-host-driver-steer.test.ts
- server/modules/providers/tests/codex-resident-background-leases.test.ts
- tasks/gap-codex-host-driver-seam-split.md
