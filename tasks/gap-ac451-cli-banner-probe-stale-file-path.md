---
id: gap-ac451-cli-banner-probe-stale-file-path
title: AC-451 判据 AC2 探针仍读 cli.service.ts，而 banner 已随 0d7a44679 搬进
  cli-help.ts（探针路径未 sweep）
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-451
---
## Proposal

**来源：本轮 gap-filing 的直接测量（不是台账尾巴）。** 2026-12-18，在 develop HEAD `6ba7a8dd2` 上直跑 AC-451 判据：

```
npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs
```

读数 `exit=1`；`tests 11 / pass 10 / fail 1`；唯一红为：

```
✖ AC2: the visible product surfaces carry the Cloudpit value (1.256502ms)
  AssertionError [ERR_ASSERTION]: the CLI banner must read Cloudpit
    at TestContext.<anonymous> (scripts/brand-allowlist-check.test.mjs:138:10)
  actual: <server/modules/cli/cli.service.ts 全文，无 banner 字符串>
  expected: /Cloudpit - Command Line Tool/
```

**机制（代码级定位，非猜测）：** AC2 在 `scripts/brand-allowlist-check.test.mjs:137-139` 直接读 `server/modules/cli/cli.service.ts` 并断言两条字符串 `Cloudpit - Command Line Tool` / `Cloudpit - Status`。但 `0d7a44679`（2026-12-17 21:12 +0800，`feat(connector): add cloudpit connector CLI, release shim and docs`）把 `showHelp`/`showStatus` 从 `cli.service.ts` 抽到新文件 `server/modules/cli/cli-help.ts`（banner 在 `:73`、status 在 `:28`），`cli.service.ts` 只保留 `import { showHelp, showStatus } from './cli-help.js'` 与 `case 'help'` / `case 'status'` 的调用。⇒ 产品面本身是对的（两处文案都写 Cloudpit），红的是**探针仍钉在旧文件路径**上；任何一次文件搬迁都会让它永久红、且与产品是否回归无关。这正是「split must sweep hard-coded probe path tables」这一类回归：按旧路径字面量 grep 就能在搬迁时发现探针表，但该提交没有做。

**为什么早先的修复没有兜住：** AC-451 的可见身份翻转先于 connector CLI 重构落地（`gap-cloudpit-visible-identity-flip` 等已 done）。`0d7a44679` 的 Touches 没有包含 `scripts/brand-allowlist-check.test.mjs`，抽出 `cli-help.ts` 时也没有按旧路径字面量 `server/modules/cli/cli.service.ts` grep 探针表，于是判据在合入当天变红而无人改探针。`done` 只代表「已合并」，对本轮仍为假的判据它是「旧修复没兜住」的证据，因此新立案而不是复用。

<!-- dedup-ref -->
去重读数（立案时实测）：`grep -rln \"^goal_ac: *AC-451\" tasks/` 命中 3 条 —— `gap-cloudpit-visible-identity-flip`、`gap-goal-054-ac451-ac452-false-form-legs-unverified-by-criterion`、`gap-brand-allowlist-ac4-pack-buffer`，`status` 逐字都是 `done`；在飞扫描（todo/ready/needs-human 且 `goal_ac: AC-451`）**0 命中**。按 file-task 2a：无在飞认领者，故新立案。相关但不同机制：`gap-remote-access-connector-cli`（done）是搬迁 `cli-help.ts` 的 mover，本任务不复用它的验收面。

**粒度：** `task-granularity-advice.js --root /data/home/yale/work/claudecodeui --touches scripts/brand-allowlist-check.test.mjs --touches server/modules/cli/cli-help.ts --json` → `peers: []`、`mentions: []` ⇒ 无合并候选，独立立案。

## Plan

1. 把 AC2 探针改到真正渲染 banner/status 的模块边界：
   - 首选：扫 `server/modules/cli/` 下的源码（`readdirSync` + `read`），断言 `Cloudpit - Command Line Tool` 与 `Cloudpit - Status` 各存在；这样后续再拆 help 模块也不会静默孤儿化探针。
   - 或：改读 `server/modules/cli/cli-help.ts`（最小改动），但必须在同一测试里加一条「banner 字符串整体消失/写回 CloudCLI 时变红」的守卫，避免下一次搬迁重演。
   - 不允许把断言放宽成「任意文件包含 Cloudpit」或删掉这两条断言。
2. 顺带把 `server/modules/cli/cli-help.ts` 声明进 `scripts/brand-allowlist-check.mjs` 的 `SCANNED_SURFACES`（kind `code`），并把同一 glob 加进测试的 `REQUIRED_SURFACES`：`brand-lines` 只匹配大写 `CloudCLI`，搬迁后 `@yalehwang/cloudcli` 这类 token 只有 `code` 面会扫，把它钉住比依赖 `server/**` 的宽扫更明确。该文件当前只有 `~/.cloudcli` 旧目录名（小写、非 token），加面后应零违规；若出现合法归属命中，用 allowlist span 处理，不得放宽 token。
3. 负控：把 `cli-help.ts` 的 banner 文本改成 `CloudCLI - Command Line Tool` → 判据必须 `exit=1` 且 AC2 点名 `server/modules/cli/cli-help.ts`；`git checkout -- server/modules/cli/cli-help.ts` 恢复后 `exit=0`。贴出变异 diff 与两次读数。
4. 回归：判据连续 3 次 exit 0；`npm run typecheck` exit 0；`pgrep` 无残留（该测试只跑 `npm pack`，不 spawn 长驻进程）。

## AC

- [x] AC1 判据在修复树上 `exit=0`：`npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs` → `fail 0`（贴读数）；AC2 不再读一个不渲染 banner 的文件。
- [x] AC2 探针与模块边界一致：`git diff` 显示 AC2 的读取目标改为渲染 `showHelp`/`showStatus` 的模块（读 `cli-help.ts` 或扫 `server/modules/cli/**`）；`grep -n "Cloudpit - Command Line Tool\|Cloudpit - Status" server/modules/cli/cli-help.ts` 两条仍在，且判据对它们的断言未被删除或放宽。
- [x] AC3 负控：把 `cli-help.ts` 的 banner 改成 `CloudCLI - Command Line Tool` 后判据 `exit=1`，失败信息点名 `server/modules/cli/cli-help.ts`；`git checkout -- server/modules/cli/cli-help.ts` 恢复后 `exit=0`。贴变异 diff 与红/绿两次读数。
- [x] AC4 搬迁守卫：若选择「改读单文件」实现，测试必须包含一条在 banner 字符串整体消失时变红的断言（例如对 `server/modules/cli/*.ts` 的扫描，或对 `showHelp` 输出的断言）；对 `server/modules/cli/cli-help.ts` 的临时移走/改错变异必须让判据红。贴变异与读数。
- [x] AC5 面声明：`server/modules/cli/cli-help.ts` 被声明为 `SCANNED_SURFACES` 的 `code` 面且出现在 `REQUIRED_SURFACES`；`runBrandAllowlistCheck({root: ROOT})` 的 `exitCode=0`、`violations=[]`（不得为此新增 allowlist 放宽）。
- [x] AC6 回归：判据连续 3 次 `exit=0`（逐次贴 `fail 0`）；`npm run typecheck` exit 0；`git status` 中除本任务 Touches 外无残留改动（负控改动必须已还原）。

## DoD

真实机制落地：判据本身（不是新写的旁路检查）在真实树上绿、在真实变异（把 banner 文案改回 CloudCLI）上红；探针的读取面与 CLI help 渲染模块的当前边界一致，且再拆一次 help 模块时会在同一判据里变红，而不是静默孤儿化。产品文案不需要改（如果 worker 发现 banner 真的写 CloudCLI，则修产品文案并作为回归证据）。合并前把绿/红/恢复三次读数、typecheck、面声明 diff 全部写进 Evidence，并说明台账未由 worker 代写。

## Evidence

实现：per-task worker，分支 `task/gap-ac451-cli-banner-probe-stale-file-path`（worktree），提交 `b0d557443`。本任务 AC 勾选与本节读数均经 Provider ABI（`task_write`）写入，未手改 `tasks/<id>.md`；worker 未代写任何 goal/台账记录。

实现方式：AC2 取 Plan 的首选方案 —— 用 `readdirSync` 扫 `server/modules/cli/*.ts` 全部顶层 TS 源，断言 `Cloudpit - Command Line Tool` 与 `Cloudpit - Status` 各自至少被一个文件携带（不再钉单一路径）。因此「下一轮把 help 渲染再拆到同目录另一个模块」保持绿；「字符串整体消失」变红（见 AC4）。

读数（2026-12-18，worktree 起点 develop `6b77fcb26`）：

1. 修复后基线：`npx tsx --tsconfig server/tsconfig.json --test scripts/brand-allowlist-check.test.mjs` → `tests 11 / pass 11 / fail 0`，`EXIT=0`。
2. AC3 负控变异（`server/modules/cli/cli-help.ts`）：
   ```diff
   -║                 Cloudpit - Command Line Tool                  ║
   +║                 CloudCLI - Command Line Tool                  ║
   ```
   判据 → `tests 11 / pass 4 / fail 7`，`EXIT=1`；AC1/AC5 违规读数逐字点名：
   `"file": "server/modules/cli/cli-help.ts"`、`"label": "server/modules/cli/cli-help.ts:73"`、
   `server/modules/cli/cli-help.ts:73 carries "CloudCLI" outside the brand allowlist`。
3. `git checkout -- server/modules/cli/cli-help.ts` 恢复后 → `tests 11 / pass 11 / fail 0`，`EXIT=0`。
4. AC4 变异（banner 字符串整体消失）：
   ```diff
   -║                 Cloudpit - Command Line Tool                  ║
   +║                 Command Line Tool                             ║
   ```
   判据 → `tests 11 / pass 10 / fail 1`，`EXIT=1`；唯一红为 AC2：
   `the CLI banner must read Cloudpit in a file under server/modules/cli/*.ts; "Cloudpit - Command Line Tool" was not found (scanned: ... server/modules/cli/cli-help.ts ...)`。
5. 恢复后 → `tests 11 / pass 11 / fail 0`，`EXIT=0`；`git status --porcelain` 只剩两个 Touches 内的脚本改动。
6. AC6 连续 3 次：run 1/2/3 各 `tests 11 / pass 11 / fail 0`，`EXIT=0`。
7. `npm run typecheck` → 根 `tsconfig.json` + `server/tsconfig.json` + `scripts/tsconfig.json` 全部通过，`EXIT=0`。
8. 面声明 diff（`scripts/brand-allowlist-check.mjs`）：新增 `{ glob: 'server/modules/cli/cli-help.ts', kind: 'code' }`，并在判据 `REQUIRED_SURFACES` 加入同一路径。`runBrandAllowlistCheck({ root: ROOT })` → `exitCode 0`、`violations []`；未新增/放宽任何 allowlist span（`cli-help.ts` 只含小写 `~/.cloudcli` 旧目录名，不匹配 `BRAND_TOKEN`）。
9. 最终树：负控变异已全部还原，仅 `scripts/brand-allowlist-check.mjs`、`scripts/brand-allowlist-check.test.mjs` 两个文件被修改并提交。

该轴仍暗,理由:本轮只修 scripts 判据探针与扫描面，未触及 L_D/L_G 架构轴，未产生 cycle/import 读数。

## Touches

- scripts/brand-allowlist-check.test.mjs
- scripts/brand-allowlist-check.mjs
- server/modules/cli/cli-help.ts (negative-control mutation only; must be reverted)
- tasks/gap-ac451-cli-banner-probe-stale-file-path.md (self)
