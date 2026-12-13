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
1. 在 `server/shared/composition.ts`（或等价）定义 `create<Feature>Module(deps)` 的类型契约：返回 routes/services/ports 的声明式装配。
2. 把 `server/index.ts` 里的路由挂载、port 安装、服务构造按模块搬进各自的 `create<Feature>Module`；index.ts 只保留 env、startServer、进程生命周期、跨模块 wiring 和一张有序模块表。
3. 保留 AC-397 的两个 turn opener 装配语句与顺序；`composition-root-wiring.test.ts` 必须继续绿。
4. 新增判据：index.ts ≤800 行；新模块注册 = 一行；`app.use` 不在模块 composition 之外出现；port 安装清单只在声明表里出现。
5. 用 fixture 证明「加一个模块 = 一个模块文件 + 一行注册」，不改 index.ts 的其他部分。

## AC
- [ ] AC1 **组合根缩小**：`server/index.ts` ≤800 行；贴 before/after `wc -l` 与模块 composition 函数清单。
- [ ] AC2 **装配搬家**：原 index.ts 中的 route/port/service 构造出现在模块 composition 文件中；index.ts 只保留声明式模块表；贴 `git diff` 结构摘要。
- [ ] AC3 **AC-397 保持**：`server/shared/tests/composition-root-wiring.test.ts` 全绿；两个 turn opener 的 AST/顺序读数不变。
- [ ] AC4 **新模块边际成本**：fixture 演示新增一个模块只需一个模块文件 + 一行注册；判据红/绿读数。
- [ ] AC5 **回归**：server 相关测试全绿；`npm run typecheck` exit 0；`architecture-ratchet`、`server-import-cycle-budget` 全绿；无新目录环。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-server-composition-root-declarative --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) index.ts 3,004→≤800 的读数；(b) 模块 composition 函数清单与一行注册示例；(c) AC-397 判据 tests/pass/fail；(d) 新模块 fixture 的红/绿读数；(e) server 测试、typecheck、cycle、ratchet；(f) anti-drift。若某个 wiring 无法搬出 index.ts，记录原因并保持 AC 未勾选，不得用注释假装搬家。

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
- server/cockpit-liaison-wiring.ts (new)
- server/mcp-control-deps.ts (new)
- server/voice-realtime-seams-wiring.ts (new)
- server/voice-realtime-handler-wiring.ts (new)
- server/websocket-wiring.ts (new)
- server/session-hosts-wiring.ts (new)
- server/http-routes-wiring.ts (new)
- server/mcp-gateway-oauth-wiring.ts (new)
- tasks/gap-server-composition-root-declarative.md