---
id: gap-ac455-remote-access-relative-import-lint-red
title: AC-455 目标退出结构门因 remote-access 拆包的前端相对 import 违反 no-restricted-imports
  判红：6 处改走 @/ 别名并整链复验绿
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-455
---
## Proposal

### 本轮直接测量（2026-12-18，主检出 develop `a4775dbde`）

AC-455 是 GOAL-053 的「目标退出结构门」criterion。本轮 gap 轮把 criterion 一字不差地直接复跑，整体 `exit 1`。逐段读数：

| 段 | 命令 | 本轮读数 |
|---|---|---|
| 存在性闸 | criterion 里的 `for f in …9 files…; do [ -f "$f" ] …` | 9/9 存在，exit 0 |
| server 判据 | `npx tsx --tsconfig server/tsconfig.json --test <8 files>` | exit 0；`tests 75 / pass 75 / fail 0` |
| electron 判据 | `npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-userdata-migration.test.mjs` | exit 0；`tests 4 / pass 4 / fail 0` |
| typecheck | `npm run typecheck` | exit 0 |
| lint | `npm run lint` | **exit 1**：6 条 `error eslint(no-restricted-imports)` |

lint 原文（`grep ': error '`）：

```
src/modules/settings/tabs/RemoteAccessSettingsTab.tsx:11:1: error eslint(no-restricted-imports): './remoteAccessApi' import is restricted from being used by a pattern. help: Use the @/ source-root alias for frontend application imports.
src/modules/settings/tabs/RemoteAccessSettingsTab.tsx:19:1: error eslint(no-restricted-imports): './RemoteAccessHubField'
src/modules/settings/tabs/RemoteAccessSettingsTab.tsx:20:1: error eslint(no-restricted-imports): './RemoteAccessSessionPanels'
src/modules/settings/tabs/RemoteAccessSettingsTab.tsx:22:1: error eslint(no-restricted-imports): './remoteAccessApi'
src/modules/settings/tabs/RemoteAccessSessionPanels.tsx:12:1: error eslint(no-restricted-imports): './remoteAccessApi'
src/modules/settings/tabs/RemoteAccessHubField.tsx:13:1: error eslint(no-restricted-imports): './remoteAccessApi'
```

其余输出只有 warning（importx 排序等），不导致 exit 1。

### 机制（一条因果链）

1. `59394bf45`（`refactor(remote-access): split hub config into ceiling-sized files`）把设置页拆成 `remoteAccessApi.ts` / `RemoteAccessHubField.tsx` / `RemoteAccessSessionPanels.tsx`，新文件用同目录相对路径互相 import（`./remoteAccessApi` 等）。
2. `.oxlintrc.json` 对前端 `src/` 覆盖层把 `no-restricted-imports` 的 `^\.{1,2}/` pattern 定为 **error**（help: Use the @/ source-root alias for frontend application imports）。
3. `npm run lint` 是判据链的最后一段，6 条 error 使它 exit 1，整个 criterion 记 fail。目录臂、`server/shared/utils.ts` 臂、8 个 cloudpit 单测与 electron 迁移测试本轮都不是红点。

### 前一次修复为何没兜住

`gap-ac455-criterion-green-after-sensevoice-falcon-typecheck-repair`（done，2026-11-27）把当时唯一的红点（typecheck 的 `@falcon/sensevoice` TS2307）等 AC-332 修好后逐段跑绿。那是 `59394bf45` 之前树上的绿；此后 remote-access 拆包引入 lint error，而 GOAL-053 已 achieved、AC-455 不在复验扫描内，中间没有机制再跑这条 criterion，直到本轮 gap 轮直测才再次暴露。

### 修复面（只改 import 说明符，不改行为）

把上列 6 处相对 import 改走 `@/` 源根别名：`@/modules/settings/tabs/remoteAccessApi`、`@/modules/settings/tabs/RemoteAccessHubField`、`@/modules/settings/tabs/RemoteAccessSessionPanels`。`RemoteAccessSettingsTab.tsx` 里 `export type { … } from './remoteAccessApi'`（约第 28 行）未被判红，同批改为别名以免下一轮换写法再红。运行时行为不变。

### 边界 / 不做

- 不加 `eslint-disable`，不改 `.oxlintrc.json` 放宽 `no-restricted-imports`。
- 不动测试文件语义、不动 cloudpit 判据文件与基线、不动 remote-access 的服务端文件。
- 不借本次修复顺带重构组件或改 UI。

<!-- dedup-ref -->同机制在别处的先例：`gap-frontend-controller-second-cut`（done）曾把 chat-session 拆包的 15 条同类 error 改成 `@/` 别名；`gap-routine-architecture-analysis-cycle-settings-hooks-tabs-scc`（done）也记录了 settings/tabs 里相对 import 必判 error。它们不是本任务的重复（不同文件、不同批次）。

## AC

- [x] AC1 `npm run lint` exit 0，且 `npm run lint 2>&1 | grep ': error '` 无输出（warning 允许，例如 importx 排序）。
- [x] AC2 8 个 server 判据文件原样执行 `npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-goal-exit-gate.test.ts server/shared/tests/cloudpit-brand-env.test.ts server/shared/tests/cloudpit-data-root.test.ts server/modules/assets/tests/cloudpit-assets-dual-root.test.ts server/shared/tests/settings-file.test.ts server/shared/tests/image-attachments.test.ts server/modules/assets/tests/image-assets.service.test.ts server/modules/websocket/tests/chat-attachment-filter.test.ts`，exit 0，汇总含 `fail 0`（立案基线 75 tests / 75 pass / 0 fail；集合增长如实写新值）。
- [x] AC3 electron 判据 `npx tsx --tsconfig server/tsconfig.json --test electron/tests/cloudpit-userdata-migration.test.mjs` exit 0，汇总含 `fail 0`（立案基线 4 tests / 4 pass / 0 fail）。
- [x] AC4 `npm run typecheck` exit 0，输出不含 `error TS`。
- [x] AC5 判据整链一次执行（存在性闸 + 8 个 server 文件 + electron 文件 + typecheck + lint，与 goals 里 AC-455 的 criterion 一致）exit 0；记录实测墙钟并与记录级 `timeoutMs=150000` 对比。
- [x] AC6 红线未被放宽：`git diff develop...HEAD -- .oxlintrc.json` 为空，且 `grep -n "eslint-disable" src/modules/settings/tabs/RemoteAccessSettingsTab.tsx src/modules/settings/tabs/RemoteAccessSessionPanels.tsx src/modules/settings/tabs/RemoteAccessHubField.tsx` 无输出。

## DoD

- **账本翻正（判据自身）**：driver 下一轮直接重跑 AC-455 的 criterion，`.quay/gate-events.jsonl` 里 AC-455 最新事件的 `verdict` 由 `fail` 翻为 `pass`；贴该事件的 timestamp、`treeSha` 与完整 reason。
- **读数原文**：AC1–AC6 的命令、exit code、关键 stdout（尤其 lint 无 `: error `、两段测试的 `fail 0`、typecheck 无 `error TS`），不得只声称通过。
- **隔离面**：`git diff --name-only develop...HEAD` 只列出三个 `src/modules/settings/tabs/*.tsx` 与本任务文件；不改 `.oxlintrc.json`、测试语义、cloudpit 判据文件与基线。
- **失败形态可读**：若 `@/` 别名在该目录解析失败（tsconfig paths / bundler），不要用继续相对路径 + 禁用规则换绿；停下 park `needs-human`，附 tsc/oxlint 原文与 `git log -1 -- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx`。

## 实现记录（2026-12-18）

### 修复
提交 `33b6088b0`：`src/modules/settings/tabs/RemoteAccessSettingsTab.tsx`、`RemoteAccessSessionPanels.tsx`、`RemoteAccessHubField.tsx` 共 6 处同目录相对 import（含 `RemoteAccessSettingsTab.tsx` 第 30 行的 type re-export）改为 `@/modules/settings/tabs/…` 源根别名，运行时行为不变。未加 `eslint-disable`，未改 `.oxlintrc.json`。

### 读数原文
- AC1 `npm run lint` → exit 0；`grep ': error '` 计数 0（仅 importx 排序等 warning）。
- AC2 8 文件 `npx tsx --tsconfig server/tsconfig.json --test …` → exit 0；`tests 75 / pass 75 / fail 0`。
- AC3 `… --test electron/tests/cloudpit-userdata-migration.test.mjs` → exit 0；`tests 4 / pass 4 / fail 0`。
- AC4 `npm run typecheck` → exit 0；`error TS` 计数 0。
- AC5 整链一次执行（存在性闸 9/9 + AC2 + AC3 + typecheck + lint）→ exit 0；实测墙钟 58641 ms，对比记录级 `timeoutMs=150000`（58.6s ≪ 150s）。
- AC6 `git diff develop...HEAD -- .oxlintrc.json` 为空；三文件 `grep eslint-disable` 无输出（exit 1）。

### 隔离面
`git diff --name-only develop...HEAD` 只列 `src/modules/settings/tabs/RemoteAccessHubField.tsx`、`RemoteAccessSessionPanels.tsx`、`RemoteAccessSettingsTab.tsx`；任务文件由 task_write 提交到 develop，不在分支差中。未改 `.oxlintrc.json`、测试语义、cloudpit 判据文件与基线。

### 合并 develop 后复验（2026-12-18）
`git merge --no-edit develop` 成功（ort，无冲突）。合并后在 worktree 重跑整链：存在性闸 9/9 + server `tests 75 / pass 75 / fail 0` + electron `tests 4 / pass 4 / fail 0` + typecheck `error TS` 0 + lint `: error ` 0，exit 0，墙钟 57880 ms。

### 判据外门读数
- anti-drift Touches：`ANTI-DRIFT OK: task gap-ac455-remote-access-relative-import-lint-red — 3 actual file(s), all within declared Touches (5 glob(s))`，exit 0。
- registry-bare-filename-scan：`--check` exit 1，报 `RED: known-sample supervisor-bus-identity.sh not found by scan (carrier plugin/scripts/quay-deliver.ts drifted or scanner broken)`。这是 scanner 自身的 delta canary，非 bare-pin 命中：本仓 `plugin/scripts/` 只有 `runner-static-gate.ts`，无 quay 的 `registry-bare-filename-scan.ts`/`quay-deliver.ts` carrier，样本必然找不到；同一 exit 1 在 develop 主检出上原样复现（pre-existing/environmental）。机械 fan-in 对该非 quay 树记 `dead-set-check: not-applicable` 放行，不据此造 carrier。

## Touches

- src/modules/settings/tabs/RemoteAccessSettingsTab.tsx
- src/modules/settings/tabs/RemoteAccessSessionPanels.tsx
- src/modules/settings/tabs/RemoteAccessHubField.tsx
- src/modules/settings/tabs/RemoteAccessSettingsTab.test.tsx
- tasks/gap-ac455-remote-access-relative-import-lint-red.md

该轴仍暗,理由:本任务只把 6 处 import 说明符改为 @/ 源根别名，未增删模块依赖边、未改架构层边界，L_D/L_G 无读数变化。