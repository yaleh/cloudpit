---
id: gap-vapid-keys-lazy-connection
title: vapid-keys.service.ts 模块级 getConnection() 惰性化（根因：import 即冻结 DATABASE_PATH）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
---
## Proposal

**机制**：`server/modules/notifications/vapid-keys.service.ts:7` 在**模块求值**时就执行 `const db = getConnection();`，于是任何 import 到 notifications barrel 的链（`@/modules/notifications/index.js` → `approval-requests.service.js` → `list/claude/runtime/{approvals,query}.js` → 各 provider → `@/modules/providers/index.js`）都会在进程早期打开共享数据库，并把 `DATABASE_PATH` 冻结在当时的取值。`gap-suite-live-database-write` 的测试侧修复（文件顶部先设私有路径）只是**绕开**它；任何未来的测试/入口只要在设路径之前 import 到这条链，就会重蹈覆辙（`dsh-real-app-acceptance.test.ts` 的注释已经为此专门写过一句）。

**修法**：把 `const db = getConnection();` 改为惰性——只在 `ensureVapidKeys()` 内取连接，`cachedKeys` 仍缓存；`getPublicKey()` / `configureWebPush()` 的调用点行为不变（仍复用进程级单例）。

**验证**：子进程探针——先设 `DATABASE_PATH=A`，import `@/modules/notifications/index.js`，再把 env 改成 `B`，调 `getConnection()`，断言 `.name === B`（修复前是 A，且路径 A 的 db 文件会被创建）。回归：notifications 既有集成测试 + typecheck/lint。

**非目标**：不改 `server/modules/auth/auth.module.ts:19` 的同类模块级连接（另一个 import 图，另行评估）；不改 `database/core` 的单例语义；不新增测试文件。

<!-- dedup-ref -->
相关但不重复：`gap-suite-live-database-write`（测试隔离 + test.sh unset）是本条的下游症状修复；`gap-database-connection-directory-cycle`（done）是目录环，不是模块级副作用。merge 候选检查返回 `peers: []`。

## AC

- [ ] AC1 红态探针（改动前逐字记录）：`d=$(mktemp -d); TSX_TSCONFIG_PATH=server/tsconfig.json DATABASE_PATH="$d/A.db" node --import tsx -e "await import('@/modules/notifications/index.js'); process.env.DATABASE_PATH='$d/B.db'; const {getConnection}=await import('@/modules/database/core/index.js'); console.log(getConnection().name)"` 输出 `$d/A.db`（非 B），退出 0。
- [ ] AC2 修复后同一探针输出 `$d/B.db`，且 `test -e "$d/A.db"` 为假（import 不再创建连接文件）。
- [ ] AC3 回归：`npx tsx --tsconfig server/tsconfig.json --test server/modules/notifications/tests/notification-orchestrator.integration.test.ts` 退出 0，`# fail 0`；子进程探针用例加进该文件（不新增测试文件）。
- [ ] AC4 范围纪律：`git diff --name-only develop...HEAD` 只列出 `server/modules/notifications/vapid-keys.service.ts`、`server/modules/notifications/tests/notification-orchestrator.integration.test.ts`、`tasks/gap-vapid-keys-lazy-connection.md`；`npm run typecheck` 退出 0；`npm run lint` 无 `: error `（写下计数）。
- [ ] AC5 全量 suite 不回归：`bash scripts/test.sh --buckets gap-vapid-keys-lazy-connection` 退出 0，写入 fail 计数。

## DoD

- 真实对象走通：AC1/AC2 的探针在**真实子进程**里跑（不是 mock），两次逐字输出入 Notes；证明“import 不再开库”是被量出来的。
- 行为等价：`getPublicKey()` 与 `configureWebPush()` 在修复后仍在临时库上返回非空 key 并完成 `webPush.setVapidDetails`（调用一次的逐字输出入 Notes）。
- 遵守 AGENTS.md；无新依赖；不新增测试文件（就地加用例）。

## Touches

- server/modules/notifications/vapid-keys.service.ts（模块级 `getConnection()` 改惰性）
- server/modules/notifications/tests/notification-orchestrator.integration.test.ts（就地加子进程探针用例）
- tasks/gap-vapid-keys-lazy-connection.md
