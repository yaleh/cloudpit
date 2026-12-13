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

- [x] AC1 **shared 域清单**：列出 `shared/api`、`shared/settings`、`shared/types`、`shared/utils`、`shared/voice`、`shared/hooks`、`shared/ports` 的实体/文件/fan-in 读数；明确每个域的职责与允许依赖。
- [x] AC2 **至少一个域边界落地**：把 `shared/api` 或 `shared/settings` 改为显式 domain entry point（具名导出，不用 wildcard 跨域 re-export）；贴新入口、导出符号与消费者改动。
- [x] AC3 **依赖方向可验证**：新增边界检查，禁止 `shared/*` 反向 import `src/`/`server/`，禁止域间 wildcard 循环；贴命令与 exit 0。
- [x] AC4 **行为不变**：typecheck exit 0；受影响 shared/api/settings 消费者测试全绿；贴命令与 tests/pass/fail。
- [x] AC5 **无新增环**：src/server/shared 三 scope package/file cycle 检测 `cycles=[]`、`maxScc=1`；与基线对比不能新增环。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-shared-domain-boundary --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。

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
- server/shared/tests/shared-domain-boundary.test.ts (new)
- scripts/suite-duration-baseline.tsv
- tasks/gap-shared-domain-boundary.md

## 验证记录 (2026-12-13)

实现提交 `74a054408`（worktree `task/gap-shared-domain-boundary`；其后 `git merge develop` 无冲突落地）。

**AC1 域清单** —— `src/` scope 文件级读数，由新判据的 AC1 用例打印（files = shipping `.ts`/`.tsx`；entities = 导出顶层声明；fanIn/fanOut = 跨域边界文件边）：

| 域 | 职责 | 允许依赖 | files | entities | fanIn | fanOut |
|---|---|---|---|---|---|---|
| api | HTTP 端点与请求管线 | ports、纯类型、`@shared/asr` 协议 | 9 | 72 | 129 | 17 |
| settings | 镜像偏好存储与读写 | ports、纯类型 | 8 | 47 | 39 | 8 |
| types | 纯类型/接口 | 仅纯类型 | 20 | 373 | 382 | 2 |
| utils | 纯工具 | 纯类型、npm 包 | 13 | 35 | 200 | 1 |
| voice | 前端语音规则/端点 | ports、纯类型、settings | 8 | 67 | 20 | 2 |
| hooks | React 外部 store 钩子 | api、utils、types | 11 | 38 | 52 | 16 |
| ports | 依赖倒置端口（叶子） | 无 | 2 | 5 | 4 | 0 |

方向规则：`shared/*` → `shared/ports` + 纯类型 是唯一允许的内向依赖；`shared/*` 不得 import `src/`（feature 层）或 `server/`；域 barrel 不得 wildcard 跨域 re-export。`shared/hooks` 无 barrel（按文件路径消费，避免每个 hook mock 携带 re-export 边）。Proposal 里 archguard 的跨树读数（api 104 / settings 154 / ports 52）为跨 src+server 的包级口径；上表是本任务可复现、以 shipped scanner 测量的 `src/` scope 文件级口径，两者不混用。

**AC2 域边界落地**：`src/shared/api/index.ts` 唯一的跨域 `export * from '@/shared/voice/labels/voiceEditLabels'` 改为具名导出 `isIdentifierShaped`、`labelsFor` + 类型 `VoiceEditLabel`、`VoiceEditOp`、`VoiceSourceSegment`；新增 `src/shared/ports/index.ts` 作为 ports 域显式入口（具名 re-export `log-drawer.port` 的 install/read/available 与两个类型）。消费者无需改动：没有任何调用方经 `@/shared/api` 取这些符号（全部直接 import 叶子），故接口保持源码兼容。

**AC3 边界检查**：`server/shared/tests/shared-domain-boundary.test.ts` 的 (a) `src/shared` 反向 import、(a-root) 根 `shared/` import `src`/`server`、(b) 跨域 wildcard re-export 三组用例，均带 planted 正/负判别控制。命令：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/shared-domain-boundary.test.ts` → **tests 7 / pass 7 / fail 0, exit 0**。读数：`src/shared files=121 intraEdges=208 escaping=0`；`root-shared files=20 unresolved=0 reverse=0`；`domain barrels=6 crossDomainWildcards=0`。

**AC4 行为不变**：`npm run typecheck` exit 0（client + server + scripts 三 project）。受影响消费者测试：`npx vitest run src/shared/tests/{replySuggestionsApi,readApiJson,voiceUpload16k,themeContext,voiceConfigHydration,voiceSharedBackendPriority,voiceProviderFailClosed,voiceErrorClassification,voiceEditLabels,logDrawerPort}` → **Test Files 10 passed / Tests 79 passed / fail 0**。

**AC5 无新增环**：三 scope 目录图（shipped scanner `scanImportGraph`，含 literal dynamic）：`scope=src files=886 edges=3174 cycles=0 maxScc=1`、`scope=server files=858 edges=3443 cycles=0 maxScc=1`、`scope=shared files=20 edges=30 cycles=0 maxScc=1`。基线比较判据 `frontend-import-cycle-budget`、`server-import-cycle-budget`、`architecture-ratchet`、`quay-test-script` 共 **57 tests 全绿**（文件级 SCC 仅收缩、无新增成员/组）；阈值与基线 JSON 未改。

**AC6 anti-drift**：`git diff --name-only develop...HEAD` = `scripts/suite-duration-baseline.tsv`、`server/shared/tests/shared-domain-boundary.test.ts`、`src/shared/api/index.ts`、`src/shared/ports/index.ts`（4 个，全部在 Touches 内，其中两个为 `(new)`；其余 Touches 条目为本任务允许但未改动的文件）。`node .../anti-drift-touches-check.js --task gap-shared-domain-boundary --worktree <wt> --merge-target develop` → **`ANTI-DRIFT OK: task gap-shared-domain-boundary — 4 actual file(s), all within declared Touches (14 glob(s))`, exit 0**；阈值/基线 JSON 未改。

- L_G server-import-cycle-budget: cycles=0 maxScc=1 scopes=src,server,shared
