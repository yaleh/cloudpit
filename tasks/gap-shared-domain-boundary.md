---
id: gap-shared-domain-boundary
title: P2 shared 分域：shared fan-in 130/97 下建立 api/settings/types/utils 域边界与依赖方向检查
status: ready
labels:
  - gap
  - P2
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard fresh package graph shows `shared/` is the dominant dependency gravity well:

- src `shared` fan-in **130**, fan-out 2
- server `shared` fan-in **97**, fan-out 9
- `shared/api` — 49 entities / 5 files, fan-in 104
- `shared/settings` — 33 entities / 7 files, fan-in 154
- `shared/ports` — 40 entities / 17 files, fan-in 52

`shared/ports` is a healthy dependency-inversion point. The risk is the rest of `shared` becoming a single dumping ground that mixes API DTOs, settings stores, UI helpers, and runtime utilities. This task defines and enforces domain boundaries inside `shared/` without changing public behavior.

**Non-goals**: no behavior change; no UI redesign; no server module move; no threshold change; do not split `shared/ports` away from its contract role.

## Plan

1. Inventory `shared/` packages/entities and classify by domain: `api`, `settings`, `types`, `utils`, `voice`, `hooks`, `ports`.
2. Define allowed dependency direction: `shared/*` may depend on `shared/ports` + pure types; no `shared/*` may import `src/` or `server/`; domain barrells must not re-export each other circularly.
3. Extract at least one domain boundary (prefer `shared/api` or `shared/settings`) into a domain entry point with explicit exports; update consumers.
4. Add a boundary/import-direction check (lint or test) that fails on reverse imports or wildcard cross-domain re-exports.
5. Run typecheck + affected tests; re-run archguard package graph and cycles.
6. Record anti-drift.

## AC

- [ ] AC1 **shared 域清单**：列出 `shared/api`、`shared/settings`、`shared/types`、`shared/utils`、`shared/voice`、`shared/hooks`、`shared/ports` 的实体/文件/fan-in 读数；明确每个域的职责与允许依赖。
- [ ] AC2 **至少一个域边界落地**：把 `shared/api` 或 `shared/settings` 改为显式 domain entry point（具名导出，不用 wildcard 跨域 re-export）；贴新入口、导出符号与消费者改动。
- [ ] AC3 **依赖方向可验证**：新增边界检查，禁止 `shared/*` 反向 import `src/`/`server/`，禁止域间 wildcard 循环；贴命令与 exit 0。
- [ ] AC4 **行为不变**：typecheck exit 0；受影响 shared/api/settings 消费者测试全绿；贴命令与 tests/pass/fail。
- [ ] AC5 **无新增环**：src/server/shared 三 scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与基线对比不能新增环。
- [ ] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-shared-domain-boundary --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。

## DoD

真实建立 shared 域边界并验证：

(a) shared 域清单、实体/文件/fan-in 与职责；
(b) 至少一个 domain entry point 的导出与消费者改动；
(c) 依赖方向检查命令与 exit 0；
(d) typecheck + 受影响测试的 tests/pass/fail；
(e) 三 scope cycle 检测 `cycles=[]` / `maxScc=1`；
(f) anti-drift 与阈值未改；
(g) 若无法拆分，记录具体耦合与 follow-up，不得只改注释或 barrel。

## Touches

- src/shared/api/index.ts
- src/shared/api/voiceConfig.ts
- src/shared/api/chatDrafts.ts
- src/shared/settings/index.ts
- src/shared/settings/userSettings.ts
- src/shared/settings/deviceSettings.ts
- src/shared/types.ts
- src/shared/utils.ts
- src/shared/utils/classNames.ts
- src/shared/ports/index.ts (new)
- src/shared/hooks/useSessionHosts.ts
- tasks/gap-shared-domain-boundary.md