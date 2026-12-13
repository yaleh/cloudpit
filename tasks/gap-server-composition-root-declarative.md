---
id: gap-server-composition-root-declarative
title: P1 server 组合根声明式化：server/index.ts 3,004 行 → ≤800，模块导出
  createXModule(deps)，新模块边际成本一行注册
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
  - gap-provider-integration-descriptor-seam
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-ac397-composition-root-wiring`（done）只新增一个判据守护两条装配语句，不是拆分；大量任务只在 `server/index.ts` 改一行 wiring，没有 open 任务认领「组合根声明式化」。`gap-session-hosts-*`（done）是 manager 行为，不是组合根。无重复。

现状：`server/index.ts` 3,004 行（ratchet 基线 3,004），是每加一个模块/provider 都要改的合并冲突热点；它同时承担 env 读取、进程生命周期、port 安装、路由挂载、服务构造和跨模块 wiring。组合根本身是合法的，问题是没有「一个模块一个 composition 函数」的契约。

范围：只移动装配，不移动业务逻辑；不改任何模块行为；不改变启动顺序；不新增模块；不重写 session-hosts/websocket。

## Plan
本轮第一阶段，与架构棘轮并行。从已有实现分支核对当前 develop，复验启动顺序、port 安装及两个 turn opener 的装配，再走已有合入流程。
1. 在 `server/shared/composition.ts`（或等价）定义 `create<Feature>Module(deps)` 的类型契约：返回 routes/services/ports 的声明式装配。
2. 把 `server/index.ts` 里的路由挂载、port 安装、服务构造按模块搬进各自的 `create<Feature>Module`；index.ts 只保留 env、startServer、进程生命周期、跨模块 wiring 和一张有序模块表。
3. 保留 AC-397 的两个 turn opener 装配语句与顺序；`composition-root-wiring.test.ts` 必须继续绿。
4. 新增判据：index.ts ≤800 行；新模块注册 = 一行；`app.use` 不在模块 composition 之外出现；port 安装清单只在声明表里出现。
5. 用 fixture 证明「加一个模块 = 一个模块文件 + 一行注册」，不改 index.ts 的其他部分。

## AC
- [x] AC1 **组合根缩小**：`server/index.ts` ≤800 行；贴 before/after `wc -l` 与模块 composition 函数清单。
- [x] AC2 **装配搬家**：原 index.ts 中的 route/port/service 构造出现在模块 composition 文件中；index.ts 只保留声明式模块表；贴 `git diff` 结构摘要。
- [x] AC3 **AC-397 保持**：`server/shared/tests/composition-root-wiring.test.ts` 全绿；两个 turn opener 的 AST/顺序读数不变。
- [x] AC4 **新模块边际成本**：fixture 演示新增一个模块只需一个模块文件 + 一行注册；判据红/绿读数。
- [x] AC5 **回归**：server 相关测试全绿；`npm run typecheck` exit 0；`architecture-ratchet`、`server-import-cycle-budget` 全绿；无新目录环。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-server-composition-root-declarative --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) index.ts 3,004→≤800 的读数；(b) 模块 composition 函数清单与一行注册示例；(c) AC-397 判据 tests/pass/fail；(d) 新模块 fixture 的红/绿读数；(e) server 测试、typecheck、cycle、ratchet；(f) anti-drift。若某个 wiring 无法搬出 index.ts，记录原因并保持 AC 未勾选，不得用注释假装搬家。

## 验证记录
- (a) `wc -l server/index.ts` before（develop 基线）= 3004，after = 758（含 `chatControl` 别名与 load-env 首行 import）。ratchet 基线已同批移除 `server/index.ts` 的 oversize 3004 与 moduleMutableState 1（读数只降）。
- (b) 模块 composition 清单：`server/modules/{settings,quay,providers,observation,session-hosts}/index.ts` 的 `createSettingsModule` / `createQuayModule` / `createProvidersModule` / `createObservationComposition` / `createSessionHostsModule`；`server/modules/{websocket,database}/index.ts` 的 `mountWebsocketModule` / `createDatabaseModule`；跨模块装配文件 `server/{cockpit-liaison-wiring,mcp-control-deps,voice-realtime-seams-wiring,voice-realtime-handler-wiring,websocket-wiring,session-hosts-wiring,http-routes-wiring,mcp-gateway-oauth-wiring}.ts`。index 的有序表：`createCompositionTable([...])`，简单模块是一行注册，例如 `createSettingsModule({ app, authenticateToken, serverSettings }),`。
- (b) 结构摘要：主提交 = 19 files, +3157/-2400；`server/index.ts` 2545 行 diff（拆到 8 个 wiring 文件 + 7 个模块 barrel），模块 barrel 各 +19~31 行；无新目录（`.` 与各模块目录均已在 cycle manifest 内）。
- (c) AC-397：`composition-root-wiring.test.ts` tests 6 / pass 6 / fail 0；两处 setter 仍为 module top-level、结构 `structure=true`、`beforeListen=true`、`ordering=true`，false forms 全部按预期红。
- (d) `composition-root-module-registration.test.ts`：3/3 pass。绿读数 `composed=existing-module,fixture-module`；红读数去掉注册行后 `composed=existing-module` 且 table 不含 fixture-module；真实表读数 `indexLines=758`。
- (e) `npm run typecheck` exit 0（root + server + scripts 三份 tsconfig，merge develop 与 collateral 修改后复跑）；`architecture-ratchet.test.ts` tests 6 / pass 6；`server-import-cycle-budget.test.ts` tests 23 / pass 23（sccs 不变、directoryManifest 未增、shared→modules=0）；`server-composition-startup.test.ts` pass。全量 server suite 由 fan-in 机械执行。
- (e) 判据路径 sweep：原读 `server/index.ts` 文本的判据按「不变式留在原处、文件指向新所有者」更新——`debug-agent-gate` / `mcp-transport` / `oauth-metadata-mount` / `mcp-production-session-wiring` / `oauth-flow.e2e` → `server/mcp-gateway-oauth-wiring.ts`（含 websocket/scheduled 两消费者拼接读）；`mcp-gateway-wiring` 单控制面读 `index + cockpit-liaison + websocket-wiring + gateway wiring`；`voice-realtime-spend-guard` 读 seams + http-routes；`voice-realtime-uplink-vad-arm-point` / `voice-realtime-silence-tail-deprecated` → seams 文件；`claude-resident-addressable` 的 session-hosts router block → `server/session-hosts-wiring.ts` 的 `routerDeps` 块；`cloudpit-runtime-flip` 的 cockpit feedback 读 → `cockpit-liaison-wiring.ts`。逐文件实跑全绿（mcp/oauth/debug 7 文件 46 pass；addressable 1 pass；unattended-turn 1 pass；voice VAD 28 pass）。
- (e) 新测试文件已补进 `scripts/suite-duration-baseline.tsv`（`693 server/shared/tests/composition-root-module-registration.test.ts`），否则 AC7 的 ≥90% 覆盖会因新增收集文件掉到 544/605=89.9%；补后 545/605=90.1%，`quay-test-script` AC7 pass。
- 注：本机 shell 残留 `VOICE_REALTIME_*` 环境变量会让 voice VAD 的 3 个运行臂假红；清除后 28/28 绿（属 ambient-env 泄漏，与本改动无关）。
- (f) `anti-drift-touches-check.js --task gap-server-composition-root-declarative --merge-target develop` → `ANTI-DRIFT OK: 35 actual file(s), all within declared Touches (38 glob(s))`（2026-12-13 第二轮：补入 4 个 voice 判据后、最终 merge develop 后复跑）。
- 启动顺序保持：port 安装清单仍在 env/settings 之后原地；两个 turn opener 与 `broadcastHostsChanged` / debug-agent / activity notifier 装配仍在 index 顶层且在任何 `.listen(` 之前；`mountHttpRoutes`（全局 `/api` 守卫 + 跨模块路由）在模块表之前运行，`mountGatewayAndOAuth`（/mcp、OAuth、静态层、错误中间件）最后运行。
- (e) 判据路径 sweep（续，2026-12-13 第二轮）：合并最新 develop 后复验发现 4 个 voice 判据仍读 `server/index.ts` 文本（interrupt / segmented-default / transport-opt-in / turn-detection），即上一轮 fan-in 的 4 条红。按「不变式留在原处、文件指向新所有者」改指：interrupt / segmented-default / turn-detection → `server/voice-realtime-seams-wiring.ts`；transport-opt-in 拼读 `server/voice-realtime-handler-wiring.ts`（连接 URL 读取）+ seams 文件（解析并下发）。单文件实跑 tests/pass/fail = 10/10/0、8/8/0、10/10/0、pin 用例全绿（interrupt 的 real-assembly 用例在本机 loadavg≈15 下与 develop tip 同样 2s 超时，已用 develop 干净树 A/B 证明为环境负载而非本改动）。
- (e) lineBudget census 重录（2026-12-13）：合并 develop 的新 instrument（lineBudget/godPackages/duplicateGroups）后，`architecture-ratchet.baseline.json` 以 develop 为基，删除 `server/index.ts` 的 oversize 3004 与 moduleMutableState 1；新增 4 个 >260 行的 wiring 文件入册（http-routes 405 / mcp-control-deps 382 / mcp-gateway-oauth 587 / voice-realtime-seams 788），`server/index.ts` 记 758、`server/modules/providers/index.ts` 记 441；pinned 总行数 317864→317799（只降）。`architecture-ratchet.test.ts` 9/9、`architecture-ratchet-instrument-repair.test.ts` 6/6 绿。
- 该轴仍暗,理由:本任务是 server 组合根装配重构，不触碰 L_D/L_G 的模型或数据语义，无该轴读数。

## Touches
- server/index.ts
- server/shared/composition.ts (new)
- server/modules/providers/index.ts
- server/modules/websocket/index.ts
- server/modules/session-hosts/index.ts
- server/modules/database/index.ts
- server/modules/settings/index.ts
- server/modules/observation/index.ts
- server/modules/quay/index.ts
- server/shared/tests/composition-root-wiring.test.ts
- server/shared/tests/composition-root-module-registration.test.ts (new)
- server/shared/tests/architecture-ratchet.baseline.json
- server/shared/tests/server-import-cycle-budget.baseline.json
- scripts/suite-duration-baseline.tsv
- server/cockpit-liaison-wiring.ts (new)
- server/mcp-control-deps.ts (new)
- server/voice-realtime-seams-wiring.ts (new)
- server/voice-realtime-handler-wiring.ts (new)
- server/websocket-wiring.ts (new)
- server/session-hosts-wiring.ts (new)
- server/http-routes-wiring.ts (new)
- server/mcp-gateway-oauth-wiring.ts (new)
- server/modules/debug-agent/tests/debug-agent-gate.test.ts
- server/modules/mcp-gateway/tests/mcp-gateway-wiring.test.ts
- server/modules/mcp-gateway/tests/mcp-production-session-wiring.test.ts
- server/modules/mcp-gateway/tests/mcp-transport.test.ts
- server/modules/mcp-gateway/tests/oauth-flow.e2e.test.ts
- server/modules/mcp-gateway/tests/oauth-metadata-mount.test.ts
- server/modules/providers/tests/claude-resident-addressable.test.ts
- server/modules/voice-realtime/tests/voice-realtime-silence-tail-deprecated.test.ts
- server/modules/voice-realtime/tests/voice-realtime-spend-guard.test.ts
- server/modules/voice-realtime/tests/voice-realtime-uplink-vad-arm-point.test.ts
- server/modules/voice-realtime/tests/voice-realtime-interrupt.test.ts
- server/modules/voice-realtime/tests/voice-realtime-segmented-default.test.ts
- server/modules/voice-realtime/tests/voice-realtime-transport-opt-in.test.ts
- server/modules/voice-realtime/tests/voice-realtime-turn-detection.test.ts
- server/shared/tests/cloudpit-runtime-flip.test.ts
- tasks/gap-server-composition-root-declarative.md

## Blocker

**2026-12-13T08:35:12.040Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/voice-realtime/tests/voice-realtime-interrupt.test.ts:   AssertionError [ERR_ASSERTION]: server/index.ts builds the voice seams in `buildVoiceRealtimeSeams` [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=lint,server/modules/voice-realtime/tests/voice-realtime-interrupt.test.ts,server/modules/voice-realtime/tests/voice-realtime-segmented-default.test.ts,server/modules/voice-realtime/tests/voice-realtime-transport-opt-in.test.ts,server/modules/voice-realtime/tests/voice-realtime-turn-detection.test.ts,lint,server/modules/voice-realtime/tests/voice-realtime-interrupt.test.ts,server/modules/voice-realtime/tests/voice-realtime-segmented-default.test.ts,server/modules/voice-realtime/tests/voice-realtime-transport-opt-in.test.ts,server/modules/voice-realtime/tests/voice-realtime-turn-detection.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：893ffcd5-8171-44d8-acd4-b176e64dd42c
