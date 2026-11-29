---
id: gap-ac455-criterion-green-after-sensevoice-falcon-typecheck-repair
title: AC-455 退出结构门仅因 typecheck 的 TS2307（@falcon/sensevoice）判红：待 AC-332 修复完成后整链复验
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-ac332-typecheck-red-sensevoice-core-falcon-import
goal_ac: AC-455
---
## Proposal

### 本轮直接测量（2026-11-27，主检出 develop `3a63dbf90`）

AC-455 是 GOAL-053 的「目标退出结构门」criterion。本轮 goal gate 在 `2026-11-27T09:45:13.627Z`（treeSha `514b48bff…`）判 `verdict=fail`（exit 2）。逐段直接复跑后，唯一红点只有 typecheck：

| 段 | 命令 | 本轮读数 |
|---|---|---|
| 存在性闸 | 判据里的 `for f in …9 files…; do [ -f "$f" ] …` | 9/9 存在，exit 0 |
| server 判据 | `npx tsx --tsconfig server/tsconfig.json --test <8 files>` | exit 0；`tests 75 / pass 75 / fail 0` |
| electron 判据 | `npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-userdata-migration.test.mjs` | exit 0；`tests 4 / pass 4 / fail 0` |
| lint | `npm run lint` | exit 0（仅 warning） |
| typecheck | `npm run typecheck` | **exit 2** |

typecheck 原文只有两条：

```
shared/asr/list/sensevoice-core/index.ts(24,38): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
shared/asr/list/sensevoice-core/index.ts(25,64): error TS2307: Cannot find module '@falcon/sensevoice/node-production' or its corresponding type declarations.
```

`npm run typecheck` 是 `tsc -p tsconfig.json && tsc -p server/tsconfig.json && tsc -p scripts/tsconfig.json` 的 `&&` 链，第一条即断，所以整个 criterion 记 fail。目录臂（recorded-change 棘轮）、`server/shared/utils.ts` 臂、8 个 cloudpit 单测、electron 迁移测试与 lint 本轮都不是红点。

### 机制（一条因果链）

1. `124914255`（2026-11-26，`feat(asr): sensevoice-core adapter consuming @falcon/sensevoice (GOAL-065 P5)`）新增 `shared/asr/list/sensevoice-core/index.ts`，第 24–25 行**静态 import** 未在 `package.json` 声明、也未安装的 `@falcon/sensevoice/node-production`（`node_modules/@falcon` 为 ENOENT）。
2. 根 `tsconfig.json` 的 `include` 含 `shared`，`server/tsconfig.json` 的 `include` 含 `../shared/**/*.ts`，所以 `npm run typecheck` 的每一条 tsc 都会编译该文件并报 TS2307。
3. 该 import 与 GOAL-053 的任何暗管道能力无关；AC-455 只是被同一条 `&&` 链连带判红。

### 去重与分工

<!-- dedup-ref -->同一修复机制已在 `gap-ac332-typecheck-red-sensevoice-core-falcon-import`（status: ready，`goal_ac: AC-332`）里在飞，其 Touches 正是 `shared/asr/list/sensevoice-core/index.ts`、`p5-smoke.mjs` 与 `src/shared/asr/tests/sensevoiceCoreAdapter.test.ts`。本任务**不重复实现**该修复，避免两个 worker 对同一组文件双写；改用顶层关系边 `depends_on: [gap-ac332-typecheck-red-sensevoice-core-falcon-import]` 声明分工，等它完成后本任务才进入 ready 并逐条复跑 AC-455 criterion。

`gap-ac455-exit-gate-carrier`（status: done，`goal_ac: AC-455`）不是本任务的重复，而是「前一次修复没兜住」的证据：它于 2026-10-31 在 develop `3b8d98ac0` 上把 AC-455 逐条跑绿，而破坏它的 `124914255` 直到 2026-11-26 才落地——复验窗口早于破坏落地；同时 GOAL-053 已 achieved，该 AC 离开复验扫描，此后没有机制再跑它，直到本轮 gap 轮重跑才再次暴露。

### 边界 / 不做

- 不在本任务里改 `shared/asr/list/sensevoice-core/*`、任何 tsconfig 或 `package.json`——那是 AC-332 任务的交付面。
- 不用 `@ts-ignore` / `@ts-expect-error` / 把 `shared/asr` 移出 tsconfig / 删除适配器来换绿。
- 不改 `goals/` 下的 AC 记录，不改判据文字，不改任何 cloudpit 测试文件。
- 本任务只登记读数：`git diff --name-only develop...HEAD` 只应列出 `tasks/gap-ac455-criterion-green-after-sensevoice-falcon-typecheck-repair.md`。

## AC

- [ ] AC1 存在性闸逐字执行判据里的 `for f in server/shared/tests/cloudpit-goal-exit-gate.test.ts server/shared/tests/cloudpit-brand-env.test.ts server/shared/tests/cloudpit-data-root.test.ts server/modules/assets/tests/cloudpit-assets-dual-root.test.ts server/shared/tests/settings-file.test.ts server/shared/tests/image-attachments.test.ts server/modules/assets/tests/image-assets.service.test.ts server/modules/websocket/tests/chat-attachment-filter.test.ts electron/tests/cloudpit-userdata-migration.test.mjs; do [ -f "$f" ] || { echo "缺判据文件：$f" >&2; exit 1; }; done`，exit 0 且输出不含「缺判据文件」。
- [ ] AC2 8 个 server 判据文件原样执行 `npx tsx --tsconfig server/tsconfig.json --test <上列 8 个 server 文件>`，exit 0，汇总段含 `fail 0`（当前基线 75 tests / 75 pass / 0 fail，若集合增长如实写新值）。
- [ ] AC3 electron 判据文件 `npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-userdata-migration.test.mjs`，exit 0，汇总段含 `fail 0`（当前基线 4 tests / 4 pass / 0 fail）。
- [ ] AC4 `npm run typecheck` exit 0，输出不含 `error TS`；同时记录 `grep -n "@falcon/sensevoice" shared/asr/list/sensevoice-core/index.ts` 与 `ls node_modules/@falcon` 的读数，说明修复来自 AC-332 任务选择的本地声明或注入，而不是把外部包装进 `node_modules`。
- [ ] AC5 `npm run lint` exit 0。
- [ ] AC6 判据整链一次执行：把 AC1–AC5 串成与 `goals/AC-455-*.md` 的 `criterion` 一字不差的一条命令，整体 exit 0；记录实测墙钟并与记录级 `timeoutMs=150000` 对比。

## DoD

- **账本翻正（判据自身）**：driver 下一轮直接重跑 AC-455 的 criterion，`.quay/gate-events.jsonl` 里 AC-455 最新事件的 `verdict` 由 `fail` 翻为 `pass`；贴该事件的 timestamp、`treeSha` 与完整 reason。
- **读数原文**：AC1–AC6 的命令、exit code、逐段墙钟与关键 stdout；不得只声称通过。
- **前一次为何没兜住（照实写进证据）**：`gap-ac455-exit-gate-carrier`（done，2026-10-31，develop `3b8d98ac0`）是当时的整链复验；破坏提交 `124914255` 于 2026-11-26 才落地，且 GOAL-053 已 achieved 离开复验扫描，所以那次绿没有覆盖后来的破坏。本任务不修改判据，翻绿只能来自 AC-332 的修复。
- **隔离面**：`git diff --name-only develop...HEAD` 只列出 `tasks/gap-ac455-criterion-green-after-sensevoice-falcon-typecheck-repair.md`；本任务不改生产代码、不改判据文件与基线。
- **失败形态可读**：若依赖完成后 `npm run typecheck` 仍红，不要用排除/忽略换绿；停下并 park `needs-human`，附两条 tsc 错与 `git log -1 -- shared/asr/list/sensevoice-core/index.ts` 原文。

## Touches

- tasks/gap-ac455-criterion-green-after-sensevoice-falcon-typecheck-repair.md