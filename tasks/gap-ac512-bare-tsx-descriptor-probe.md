---
id: gap-ac512-bare-tsx-descriptor-probe
title: AC-512 判据裸 tsx 命令仍红：descriptor 契约测试静态 import @/ 别名，真实读数须搬进
  server-tsconfig 子进程探针
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-512
---
## Proposal

来源：本轮 gap-filing 直接复跑 AC-512 的判据命令（不是台账转述）。GOAL-063 `AC-512` 的 `criterion` 是一个固定命令：`npx tsx --test server/modules/providers/tests/provider-descriptor-consistency.test.ts`。当前直接运行 exit 1：

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules' imported from /data/home/yale/work/claudecodeui/server/modules/providers/tests/provider-descriptor-consistency.test.ts
ℹ tests 1 / ℹ pass 0 / ℹ fail 1
```

### 为什么更早的修法没有兜住

唯一 claim 过 AC-512 的任务 `gap-provider-capability-composition` 已是 `done`，其 AC 在落地时被改写成 `npx tsx --tsconfig server/tsconfig.json --test ...`，并在验证记录里写「authored AC literal omitted --tsconfig」。这解释了**执行者的 AC** 为何绿，却没有改变 goal criterion 的 `criterion` 字段：driver 每轮仍按原文复跑裸命令，读数仍是 fail（最新 evidence 2026-12-15T03:57:16Z）。机制是确定性的，不是环境 flake：

- tsx 4.21.0 的 alias 只从 **cwd 的 tsconfig** 加载（`get-tsconfig` 的 `getTsconfig()` 无参调用；只有 `--tsconfig` / `TSX_TSCONFIG_PATH` 能改），cwd=仓库根 ⇒ 根 `tsconfig.json` 生效，其 `paths` 为 `"@/*": ["src/*"]`。
- 判据文件顶层有值导入 `@/modules/providers/...` ⇒ tsx 先映射到 `src/modules/...`（不存在），再退回 Node 包解析 `@/modules`（scoped 包 `@` + `modules`）⇒ `ERR_MODULE_NOT_FOUND`。
- 服务端的 `"@/*": ["server/*"]` 只存在于 `server/tsconfig.json`，裸命令不传它。

⛔ 不能用的「修法」：把根 tsconfig 的 `"@/*"` 扩成 `["src/*", "server/*"]`。`src/shared/types.ts` 与 `server/shared/types.ts` 同名共存，扩展名探测会把服务端测试静默绑到前端类型（反之亦然），等于把判据改成量错对象；也不能改 criterion 命令、加 skip、或把六条行为断言删掉。

### 修法

判据文件本身在**模块求值阶段**不解析任何 `@/` 值别名，把真实读数搬进**已有的子进程探针**（该文件已经用 `--tsconfig server/tsconfig.json` 重新 spawn 自己来测 debug 组合）：

1. 顶层只保留 node 内置导入与 `import type`（tsx/esbuild 会擦除 type-only 导入；已实测：一个只有 `import type ... from '@/...'` 的文件在仓库根 `npx tsx` 下正常运行）。
2. `PROBE_VAR` 分支里用 `await import('@/modules/providers/index.js')` 动态取生产模块，`installProviderHostComposition({ sessionHostManager: installedManager })`，在子进程内跑全部读数：descriptor 列表、capability 行一致性、无 host driver 的 provider、注入 manager 的行为读数（`opened` 计数）、无 manager 的 fail-closed（`CODEX_HOST_PORT_MISSING`），打印一行 JSON marker。
3. 父进程（裸命令下可运行）只做两件事：解析子进程 JSON 断言，以及现有的源码字面量结构断言（readFileSync）。
4. 六条 test 名称与断言强度保持不变；debug 组合仍只在 `DEBUG_AGENT=1` 的子进程里测量。

<!-- dedup-ref -->机制去重（本轮）：`grep -rl '^goal_ac: AC-512' tasks/*.md` 只命中 `gap-provider-capability-composition`（done）——它是「更早修法没兜住」的证据，不是重复；在飞（todo/ready/needs-human）claim AC-512 的任务 0 命中。`task-granularity-advice.js --touches server/modules/providers/tests/provider-descriptor-consistency.test.ts --json` ⇒ `peers: []`、`mentions: []` ⇒ kept separate（独立验收面是判据命令本身能否跑通）。

## Plan

1. 在判据文件内把生产导入改为探针分支内的动态 import；把行为读数集中到一次普通子进程 + 一次 `DEBUG_AGENT=1` 子进程。
2. 父进程测试解析 JSON 并保留原有六条断言与源码结构断言；保持 test 名可 grep。
3. 跑裸判据命令（AC1）、canonical runner（AC4）、typecheck 与 provider 测试语料预算（AC4）；语料行数若增长，按 `RECORDED CHANGE` 重钉 `PROVIDER_TEST_LOC_BUDGET`。
4. 负控制：临时翻转一条期望值证明断言承重，再还原。

## AC

- [x] AC1 判据字面命令转绿：`npx tsx --test server/modules/providers/tests/provider-descriptor-consistency.test.ts`（不带 `--tsconfig`、不设 `TSX_TSCONFIG_PATH`）exit 0，输出 `ℹ tests 6`、`ℹ pass 6`、`ℹ fail 0`。
- [x] AC2 父进程不再依赖 `@/` 值别名：`grep -c "from '@/" server/modules/providers/tests/provider-descriptor-consistency.test.ts` == 0；子进程 spawn 参数含 `--tsconfig` 与 `server/tsconfig.json`（grep 命中）；六条 test 名称仍在（`grep -c "^  test('"` == 6）。
- [x] AC3 断言承重（负控制）：临时把父进程里 cursor 的期望 `lifecycleModes` 从 `['per-run']` 改成 `['resident']`，重跑 AC1 命令 ⇒ exit ≠ 0 且失败用例名含 `no host driver is described as per-run only`；还原后同一命令 exit 0，`git status --porcelain` 对该文件为空。
- [x] AC4 连带门：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-descriptor-consistency.test.ts` exit 0；`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0（若 provider 测试语料行数增长，已按 RECORDED CHANGE 重钉 `PROVIDER_TEST_LOC_BUDGET` 并记录 old→new）；`npm run typecheck` exit 0。

## DoD

AC-512 的判据命令在本任务 worktree 真实 exit 0（裸命令，6/6），合入 develop 后 driver 的独立复跑把 AC-512 从 fail 读成 pass；测试仍通过子进程真实驱动 `providerRegistry` / `providerCapabilitiesService` / Codex driver（无假表、无 skip、无放宽期望），debug 组合仍在 `DEBUG_AGENT=1` 子进程中测量；`git diff -- tsconfig.json server/tsconfig.json` 为空（不放宽任何别名映射）。

## Evidence

2026-12-15，worktree `gap-ac512-bare-tsx-descriptor-probe`（merge head 8654c1be1，已并入 develop）：

- AC1：裸命令（cwd=worktree 根，`env -u TSX_TSCONFIG_PATH`）exit 0 ⇒ `ℹ tests 6 / ℹ pass 6 / ℹ fail 0`。六条用例名逐条出现，含 `a provider that mounts no host driver is described as per-run only`。
- AC2：`alias_imports=0`、`--tsconfig` 命中、`server/tsconfig.json` 命中 4 次、`^  test('` == 6。
- AC3：把第 310 行期望改成 `['resident']` ⇒ AC1 命令 exit 1，失败用例名即 `a provider that mounts no host driver is described as per-run only`（tests 6 / pass 5 / fail 1）；`git checkout` 还原后该文件 `git status --porcelain` 为空。
- AC4：canonical runner 6/6 exit 0；`provider-runtime-contract.test.ts` 10/10 exit 0（含 `provider test LOC ratchet` 通过，合并后预算 105,073）；`npm run typecheck`（root + server + scripts 三段 tsc --noEmit）exit 0。
- DoD：`git diff -- tsconfig.json server/tsconfig.json` 行数 0。
- 合并冲突：`provider-runtime-contract.test.ts` 的 LOC 预算 hunk 按语义并集解决——保留两条 `RECORDED CHANGE`（AC-512 +137；launch-search +478），pin 取合并语料实测值 105,073（104,458+137+478），实测读数与 pin 精确相等。

## ADR-007 暗轴

该轴仍暗,理由:本任务只把 AC-512 判据文件的求值期别名值导入搬进已有子进程探针，并把 provider 测试 LOC 预算按合并语料重钉（104,458→104,595，随后合并 develop 的 launch-search 增量重钉为 105,073），未改生产模块依赖边、包分层或导入图，未取得 L_D/L_G 结构读数。

## Touches
- server/modules/providers/tests/provider-descriptor-consistency.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- tasks/gap-ac512-bare-tsx-descriptor-probe.md

## Blocker

**2026-12-15T04:14:38.988Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=merge-develop: Auto-merging server/modules/providers/tests/provider-runtime-contract.test.ts
CONFLICT (content): Merge conflict in server/modules/providers/tests/provider-runtime-contract.test.ts
Automatic merge failed; fix conflicts and then commit the result.
- run_id：wk-prod-anchor
- session_id：6dad4bc9-1258-4e4e-b8e9-4fac7705471d

**2026-12-15 — 已解除**：同一 worktree 内按语义并集解决上述冲突（两条 RECORDED CHANGE 全保留，pin 105,073 = 合并语料实测值），`git commit --no-edit` 完成合并（8654c1be1）；随后四个 AC 在合并后的树上逐条复验为绿。