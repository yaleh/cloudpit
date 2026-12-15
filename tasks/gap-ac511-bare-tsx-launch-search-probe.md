---
id: gap-ac511-bare-tsx-launch-search-probe
title: AC-511 判据裸 tsx 命令仍红：provider-launch-search-owner 契约测试在模块求值期解析 @/
  别名，真实读数须搬进 server-tsconfig 子进程探针
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-511
---
## Proposal

来源：本轮 gap-filing 直接复跑 AC-511 的判据命令（不是台账转述）。GOAL-063 `AC-511` 的 `criterion` 是一个固定命令：`npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts`。当前直接运行（cwd=仓库根，`env -u TSX_TSCONFIG_PATH`）exit 1：

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules' imported from /data/home/yale/work/claudecodeui/server/modules/providers/tests/provider-launch-search-owner.test.ts
ℹ tests 1 / ℹ pass 0 / ℹ fail 1
```

同一文件换本仓 runner `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-launch-search-owner.test.ts` 实测 `tests 4 / pass 4 / fail 0`、exit 0，说明**能力分派的实现面当前是对的**，缺口在判据文件本身的模块求值期别名解析，不在 provider 能力代码。

### 为什么更早的修法没有兜住

唯一 claim 过 AC-511 的任务 `gap-provider-launch-search-owner` 已是 `done`，其 Evidence 逐字写了「The AC's literal command omits `--tsconfig server/tsconfig.json`」，并在任务内把 AC 改写成带 flag 的形式。但 goal criterion 的 `criterion` 字段仍是裸命令，driver 每轮按原文复跑，读数仍 fail（AC-511 最新 evidence 2026-12-15T04:18:48Z，`ERR_MODULE_NOT_FOUND`）。机制是确定性的，不是环境 flake：

- tsx 4.21.0 的 alias 只从 cwd 的 tsconfig 加载（`get-tsconfig` 的 `getTsconfig()` 无参调用；只有 `--tsconfig` / `TSX_TSCONFIG_PATH` 能改），cwd=仓库根 ⇒ 根 `tsconfig.json` 生效，其 `paths` 为 `"@/*": ["src/*"]`。
- 该文件在模块求值期就有顶层 `await import('@/modules/database/index.js')` 等动态导入（第 61-78 行）。顶层 await 在任何 test 注册之前执行 ⇒ 整个文件在注册前就死于 `ERR_MODULE_NOT_FOUND`，tester 只看到 1 个 failed file、0 个用例。
- 服务端的 `"@/*": ["server/*"]` 只存在于 `server/tsconfig.json`，裸命令不传它。

⛔ 不能用的「修法」：

- 把根 tsconfig 的 `"@/*"` 扩成 `["src/*", "server/*"]`：`src/shared/types.ts` 与 `server/shared/types.ts` 同名共存，扩展名探测会把服务端测试静默绑到前端类型（反之亦然），等于把判据改成量错对象。
- 改 criterion 命令、加 skip、删断言、弱化 arm：判据是判官，命令行与 expect 都不动。
- 只把动态 import 挪进 test 回调：模块注册能过，但用例执行时仍在父进程用根 tsconfig 解析 `@/`，同一 `ERR_MODULE_NOT_FOUND` 让测试红，不是绿。

### 修法（本轮已在同类判据 AC-512 上验证可跑）

`gap-ac512-bare-tsx-descriptor-probe` 分支的 `provider-descriptor-consistency.test.ts` 已采用同一形状，其裸命令在本 worktree 实测 `tests 6 / pass 6 / fail 0`。本题按同一机制改造 `provider-launch-search-owner.test.ts`：

1. 判据文件在**模块求值阶段不解析任何 `@/` 值别名**：顶层只保留 node 内置导入与 type-only 形式（写成 `type X = import('@/shared/...').X`，tsx/esbuild 会擦除；不保留 `from '@/…'` 的类型 import，便于 grep 机械证明）。
2. 文件加 `PROBE_VAR` 分支：父进程 spawn 自己（`process.execPath` + `node_modules/tsx/dist/cli.mjs --tsconfig server/tsconfig.json <this file>`，env 带 `PROBE_VAR=1`）；子进程在 `server/tsconfig.json` 下动态 import 生产模块，跑完 arm (a)-(d) 的全部读数，打印一行 JSON marker；该分支不注册 test。
3. 父进程（裸命令下可运行）只做两件事：解析子进程 JSON 并按原断言强度断言；arm (e) 的源码结构断言仍用 `readFileSync` 直接读三个 shared caller。
4. 四条 test 名称保持不变（可 grep），子进程探针必须真实驱动 `initializeDatabase`/`sessionsDb`/`sessionProfileBindingDb`、真实 `POST /api/providers/sessions`、真实 `searchConversations` 与能力注册表；不得 fake 表、不得 skip、不得放宽期望。

<!-- dedup-ref --> 机制去重（本轮）：`grep -rl '^goal_ac: AC-511' tasks/*.md` 只命中 `gap-provider-launch-search-owner`（done）——它是「更早修法没兜住」的证据，不是重复；在飞（todo/ready/needs-human）claim AC-511 的任务 0 命中。同根因的 `gap-ac512-bare-tsx-descriptor-probe`（ready）修的是另一个判据文件 `provider-descriptor-consistency.test.ts`，与本题的独立验收面（AC-511 自有判据命令与四条行为臂）不同，且 `task-granularity-advice.js --touches server/modules/providers/tests/provider-launch-search-owner.test.ts --touches server/modules/providers/tests/provider-runtime-contract.test.ts --json` ⇒ `peers: []`、`mentions: []`，故 kept separate（独立验收面：判据命令本身能否跑通）。

## Plan

1. 在判据文件内把生产导入全部改为探针分支内的动态 import；把 arm (a)-(d) 的行为读数集中到一次子进程探针，父进程解析 JSON。
2. 父进程保留原来四条 test 名称与断言强度；arm (e) 的源码扫描仍在父进程用 `readFileSync`。
3. 跑裸判据命令（AC1）、本仓 canonical runner（AC4）、`provider-runtime-contract.test.ts` 与 `npm run typecheck`；provider 测试语料行数若增长，按 `RECORDED CHANGE` 重钉 `PROVIDER_TEST_LOC_BUDGET`。
4. 负控制：临时翻转一条期望值证明断言承重，再还原并确认工作树干净。
5. 检查 `scripts/suite-duration-baseline.tsv` 中该文件的既有行；`reseal-change-impact-pins.mjs` 对既有行保持 byte-identical，若 `quay-test-script` AC7 覆盖率读数报警则按脚本重钉。

## AC

- [x] AC1 判据字面命令转绿：`env -u TSX_TSCONFIG_PATH npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts`（cwd=仓库根，不带 `--tsconfig`、不设 `TSX_TSCONFIG_PATH`）exit 0，stdout 含 `ℹ tests 4`、`ℹ pass 4`、`ℹ fail 0`。
- [x] AC2 文件模块求值期无 `@/` 值别名：`grep -c "from '@/" server/modules/providers/tests/provider-launch-search-owner.test.ts` == 0；`grep -n "await import('@/" <file>` 的每一处命中都位于 `async function runProbe` 函数体内（命中行号 > `grep -n "async function runProbe"` 的行号），父进程 test 区不含 `@/` 字面量；子进程 spawn 参数逐字含 `--tsconfig` 与 `server/tsconfig.json`；四条 test 名称仍在（`grep -c "^test('"` == 4）。
- [x] AC3 断言承重（负控制）：临时把父进程里 `totalMatches` 的期望从 3 改成 4（或把 parsedProviders 期望加入 `opencode`），重跑 AC1 命令 ⇒ exit ≠ 0 且失败用例名含 `conversation search parses each provider through its registered capability`；`git checkout` 还原后同一命令 exit 0，`git status --porcelain -- server/modules/providers/tests/provider-launch-search-owner.test.ts` 为空。
- [x] AC4 连带门：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-launch-search-owner.test.ts` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0（若 provider 测试语料行数增长，已按 RECORDED CHANGE 重钉 `PROVIDER_TEST_LOC_BUDGET` 并记录 old→new）；`npm run typecheck` exit 0。

## Evidence

- AC1（裸判据命令，cwd=worktree 根，`env -u TSX_TSCONFIG_PATH`）：`ℹ tests 4 / ℹ pass 4 / ℹ fail 0`，exit 0。
- AC2（机械读数）：`grep -c "from '@/" … == 0`；`await import('@/` 命中行 173/178/183/184/185/186，均 > `async function runProbe` 行 166；`grep -c "^test('"` == 4；spawn 参数为 `[tsxCli, '--tsconfig', 'server/tsconfig.json', THIS_FILE]`（`--tsconfig` 与 `server/tsconfig.json` 逐字相邻）。父进程四条 test 体内无 `@/` 字面量（仅顶层 65-66 行为 type-only `import('@/…')` 类型别名，esbuild 擦除）。
- AC3（负控制）：把 `search.totalMatches` 期望 3 → 4 ⇒ 裸命令 exit 1，失败用例名逐字 `conversation search parses each provider through its registered capability`；`git checkout -- <file>` 还原后同一命令 `tests 4 / pass 4 / fail 0` exit 0，`git status --porcelain -- <file>` 为空。
- AC4（连带门）：本文件 + `provider-runtime-contract.test.ts` canonical runner 合并 `tests 14 / pass 14 / fail 0`，exit 0；`npm run typecheck`（tsconfig + server/tsconfig + scripts/tsconfig）exit 0。合并 develop 后 provider 测试语料实测 105,872 行；本文件按 RECORDED CHANGE 在 develop 的 105,641 之上重钉 105,641 → 105,872（+231；708 行文件读 709）。
- merge-develop（2026-12-15）：`provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET` 注释与常量在 develop 侧（+338 disposal coordinator、105,641）与分支侧（AC-511 +231、105,534）冲突；按语义并集保留全部五条 delta（+230/+137/+478/+338/+231）并取实测合并读数 105,872，ratchet 用例在合并后仍 14/14 通过。
- 判据实现面未改：`git diff -- tsconfig.json server/tsconfig.json` 为空（未放宽任何别名映射）。
- ADR-007 暗轴：本任务只改判据文件的模块求值形状（父进程 spawn 子探针），未触及架构分层读数。
该轴仍暗,理由:仅测试判据的父/子进程求值形状变化，架构分层读数（L_D/L_G）无新增量，不适用本轴。

## DoD

AC-511 的判据命令在本任务 worktree 真实 exit 0（裸命令，4/4）；合入 develop 后 driver 的独立复跑把 AC-511 从 fail 读成 pass；测试仍通过子进程真实驱动 `sessionsDb` / `sessionProfileBindingDb`、真实 `POST /api/providers/sessions`、真实 `searchConversations` 与能力注册表（无假表、无 skip、无放宽期望）；arm (e) 仍断言三个 shared caller 无 provider-name branch；`git diff -- tsconfig.json server/tsconfig.json` 为空（不放宽任何别名映射）。

## Touches

- tasks/gap-ac511-bare-tsx-launch-search-probe.md
- server/modules/providers/tests/provider-launch-search-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts

## Blocker

**2026-12-15T04:48:00.754Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/providers/tests/provider-runtime-contract.test.ts
CONFLICT (content): Merge conflict in server/modules/providers/tests/provider-runtime-contract.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：632f31c7-5adb-4c2b-86fd-200e7e2081cd
- 本轮已解决：冲突按语义并集解决并 `git commit --no-edit` 完成 merge（commit 95af92fad），drawer 保留历史记录。