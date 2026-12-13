---
id: gap-server-bootstrap-import-elision
title: Restore the server bootstrap evaluation order elided by tsc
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

`server/index.ts:3` 的 `import { DATA_ROOTS } from './load-env.js';` 没有任何值使用（唯一使用点在 2026-12-13 16:16 的 `79d4f72d4 refactor(server): make the composition root declarative` 中搬进 `server/cockpit-liaison-wiring.ts`）。TypeScript 默认的 import elision 会删除「所有绑定都未使用」的 named import，于是编译产物 `dist-server/server/index.js` 里没有任何 `./load-env.js` 的求值。

后果链（2026-12-13 18:55 重建 + 重启后实测）：`server/modules/database/index.js` 在入口 import 列表中先于 `server/cockpit-liaison-wiring.js`（后者才间接引入 load-env）求值，`server/modules/database/core/index.ts` 的 `resolveDatabasePath()` 读到的 `process.env.DATABASE_PATH` 仍为空，回落到 legacy 路径 `dist-server/database/auth.db`。该文件是本次启动新建的空库（users 表 0 行），`GET /api/auth/status` 返回 `needsSetup:true`，前端渲染 `SetupForm`（注册页）而不是 `LoginForm`。真实数据仍在 `~/.cloudpit/auth.db`（users=8，含 `yale`），未被触碰。

证据（实测读数）：`grep -c load-env dist-server/server/index.js` → 0；进程 fd 20 → `.../dist-server/database/auth.db`；两个库 users 计数 0 vs 8；启动日志里 `Created database directory: .../dist-server/database` 没有时间戳（load-env 安装的 console stamp 尚未生效），而后续行有时间戳——求值顺序的直接读数。

修复：把入口第一条 import 改成不可消除的副作用形式 `import './load-env.js';`；并新增两道判据：(a) 用项目自己的 TypeScript 转译入口源码，断言 emit 后第一条 import 是 `./load-env.js`（改回 named import 的内存副本必须红）；(b) 子进程以临时 HOME、未设 `DATABASE_PATH` 启动入口，断言实际打开的数据库是 `<tmp>/.cloudpit/auth.db`。同时把 `cloudpit-runtime-flip.test.ts` 里只读源码文本的 `firstImport` pin 改成断言副作用形式，并补 emit 读数。

<!-- dedup-ref --> 相关任务 `gap-server-composition-root-declarative`（done）与 `gap-ac397-composition-root-wiring`（done）是本次回归的来源与既有装配判据；本任务只负责恢复求值顺序并补 emit/运行时判据，不重复它们的模块表/装配范围。`gap-discussion-lane-session-route-readonly-contract`（ready）也声明 `server/index.ts`，机制（讨论 lane 路由）不同，保持独立；本任务只改入口第 3 行 import 与测试，不动讨论 lane 的装配。

## AC

- [ ] `server/index.ts` 的第一条 import 是不可消除的副作用 import：`grep -nE "^import './load-env.js';$" server/index.ts` 命中第 3 行；`grep -n "DATA_ROOTS" server/index.ts` 无残留的值使用（或按实现删除该绑定）。
- [ ] 新增判据用项目 TypeScript（`ts.transpileModule` 或 `ts.createProgram`，与 `server/tsconfig.json` 相同的 module 设置）转译 `server/index.ts`，断言 emit 产物的第一条 import 是 `./load-env.js`；把源码改回 `import { DATA_ROOTS } from './load-env.js'` 的内存副本必须红，逐字打印 emit 读数。
- [ ] 新增子进程运行时判据：`HOME=<tmp>`、未设 `DATABASE_PATH`、`SERVER_PORT=<free>` 启动 `server/index.ts`，断言 `<tmp>/.cloudpit/auth.db` 被创建/打开，且 `GET /api/auth/status` 的 `needsSetup` 反映该临时库（全新 HOME 为 `true`）；断言后关闭进程并释放端口，读数含实际打开的数据库绝对路径。
- [ ] `cloudpit-runtime-flip.test.ts` 的 `firstImport` pin 改为副作用形式（`import './load-env.js';`），不再用只读源码文本的 named-import 正则；该文件单文件运行 exit 0。
- [ ] 定向判据全绿：`npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts` exit 0；`npm run typecheck` exit 0；`npm run lint` exit 0。
- [ ] anti-drift：`node /home/yale/.claude/plugins/cache/quay/quay/0.35.0/scripts/dist/anti-drift-touches-check.js --task gap-server-bootstrap-import-elision --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK`，`git diff --name-only` 只含本任务 Touches。

## DoD

在隔离 worktree 里真实启动入口（临时 HOME、未设 `DATABASE_PATH`）：实际打开的数据库是 `<tmp>/.cloudpit/auth.db`，`/api/auth/status` 的 `needsSetup` 随该库 users 表变化（空库 true、种一个用户 false）；把入口改回 named import 后同一读数翻转（红），改回副作用形式后恢复（绿）。生产服务在 rollout 时重建并重启，`GET /api/auth/status` 返回 `needsSetup:false` 且 `yale` 用户可登录——该生产复验由操作者执行（待外部）。

## ADR-007 暗轴记录

该轴仍暗,理由:本任务是服务端启动求值顺序与判据修复，不触碰 L_D/L_G 的模型或数据语义。

## Touches

- server/index.ts
- server/shared/tests/cloudpit-runtime-flip.test.ts
- tasks/gap-server-bootstrap-import-elision.md
