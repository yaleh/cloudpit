---
id: gap-cli-version-no-db-init
title: "`cloudpit --version` 在 DB 初始化前短路"
status: ready
labels:
  - gap
  - defect
  - P2
parent: null
children: []
extra:
  schema: execution
  priority: P2
---
## Proposal

`cloudpit --version` 现在先打印 "No .env file found" 与 "Database journal mode: wal"，然后才打印版本，因为 `cli.ts` 先构造 application；这让安装验证很吵，并暗示动过状态。

Proposal：在 `server/modules/cli/cli.ts` 的任何 DB/服务初始化之前处理 `--version`/`-v`，只打印版本；在 `server/modules/cli/tests` 覆盖无 .env/无数据库的情形。

<!-- dedup-ref --> 机制去重：开放集合无 CLI --version 短路任务；store 对 "No .env file found" 零命中。独立立案。

## Plan

1. `server/modules/cli/cli.ts`：在 argv 解析的最前处拦截 `--version`/`-v`，打印 package.json version 后立即返回，不初始化 DB/服务。
2. 新测试 `server/modules/cli/tests/cli-version-short-circuit.test.ts`：子进程在无 .env、无数据库的临时 HOME 下跑 `--version`，断言 stdout 只有版本、stderr 不含 "No .env file found"/"Database journal mode"，且未创建 DB 文件。
3. 回归：非 `--version` 路径行为不变。

## AC

- [x] AC1 `npx tsx --tsconfig server/tsconfig.json --test server/modules/cli/tests/cli-version-short-circuit.test.ts` 退出 0：`--version` stdout 只有版本行，stderr 不含 DB/env 噪声。
- [x] AC2 无副作用：临时 HOME 下运行后没有创建数据库文件、没有 "Database journal mode" 日志。
- [x] AC3 `-v` 等价；非 `--version` 命令（如 help）仍走原路径，回归测试通过。
- [x] AC4 `npm run typecheck` 退出 0。

## DoD

真实子进程跑 `cloudpit --version`：只输出版本，无 DB journal / .env 噪声，且临时目录未出现数据库文件；`-v` 同形；回归命令通过。读数（stdout/stderr、文件存在性）写入 Evidence。

## Evidence

- AC1 命令：`npx tsx --tsconfig server/tsconfig.json --test server/modules/cli/tests/cli-version-short-circuit.test.ts` → exit 0，3/3 pass。
- AC1 真实子进程读数（`HOME=<empty tmp>`，`server/modules/cli/cli.ts --version`）：stdout bytes = `3 . 3 . 2 \n`（恰好一行版本，无时间戳前缀），stderr bytes = 0，exit 0。
- AC2 无副作用：该次 `--version` 之后 `find "$HOME" -mindepth 1 | wc -l` = 0 —— 未生成 `~/.cloudpit`、`auth.db`，也无 "Database journal mode"。
- AC3 `-v` 与 `--version` 同形（stdout `3.3.2\n`，stderr 空，exit 0）；`help` 仍输出 `Usage:` / `cloudpit [command] [options]` 且 exit 0。回归：`cli-environment-bootstrap.test.ts` + `cli.service.test.ts` 7/7 pass，`connector-cli.test.ts` 7/7 pass（其中真实 `cloudpit connector --version` 仍为 connector identity JSON，未被短路）。
- AC4：`npm run typecheck` → exit 0（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json 三个项目）。
- DoD：以上读数均来自真实 CLI 入口的子进程（隔离空 HOME），不是进程内 mock。

该轴仍暗,理由:--version 短路是入口处的早返回，不新增模块、依赖边或数据流，无架构轴读数。

## Touches

- tasks/gap-cli-version-no-db-init.md
- server/modules/cli/cli.ts
- server/modules/cli/tests/cli-version-short-circuit.test.ts (new)