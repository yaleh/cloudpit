---
id: gap-ac509-bare-tsx-disposal-coordinator-test
title: AC-509 判据裸 tsx 命令仍红：session-disposal-coordinator 契约测试在模块求值期解析 @/ 别名，须自注册
  server tsconfig
status: ready
labels:
  - gap
  - defect
parent: null
children: []
extra:
  schema: execution
goal_ac: AC-509
---
## Proposal

来源：本轮 gap-filing 直接复跑 AC-509 的判据命令（不是台账转述）。GOAL-063 `AC-509` 的 criterion 是固定命令串 `npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts`。cwd=仓库根、`env -u TSX_TSCONFIG_PATH -u TSX_TS_CONFIG_PATH` 实测 exit 1，stderr 逐字：

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules' imported from /data/home/yale/work/claudecodeui/server/modules/providers/tests/session-disposal-coordinator.test.ts
ℹ tests 1
ℹ pass 0
ℹ fail 1
```

同一文件用本仓 runner 形态 `env TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` 实测 exit 0、`tests 5 / pass 5 / fail 0`。⇒ 会话销毁统一策略的实现面当前是对的，缺口在判据文件自身的模块求值期别名解析，不在 sessions/disposal 生产代码。

### 为什么上一轮的 done 没有守住

唯一 claim 过 AC-509 的任务 `gap-session-disposal-coordinator` 已是 `done`。它的 Evidence 自己就写明：AC1 用 `TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test ...` 跑绿，并逐字记录「The command without `TSX_TSCONFIG_PATH` exits 1 with `ERR_MODULE_NOT_FOUND: Cannot find package '@/modules'`」。但 goal criterion 字段没有 env 前缀，driver 每轮按原文复跑，所以 AC-509 最新 evidence 仍是 fail（2026-12-15T04:50:20Z，`ERR_MODULE_NOT_FOUND`）。机制是确定性的，不是环境 flake：

- tsx 4.21.0 的 path alias 默认从 cwd 的 tsconfig 加载；cwd=仓库根 ⇒ 根 `tsconfig.json` 生效，其 `"@/*": ["src/*"]`，而仓库没有 `src/modules`。
- 服务端的 `"@/*": ["server/*"]` 只存在于 `server/tsconfig.json`；本仓 `scripts/test.sh` 对所有 server 文件固定 export `TSX_TSCONFIG_PATH=server/tsconfig.json`，裸判据命令不经过它。
- 该判据文件顶层有 7 个 `@/` 值导入，模块求值期就死掉，`node:test` 只看到 1 个 failed file、0 个用例。

⛔ 不用的「修法」：改 criterion 命令串 / 加 skip / 删断言 / 弱化 arm；把根 tsconfig 的 `@/*` 扩成 `["src/*", "server/*"]`（`src/shared/types.ts` 与 `server/shared/types.ts` 同名共存，扩展名探测会把服务端判据静默绑到前端类型）；只把动态 import 挪进 test 回调（父进程仍用根 tsconfig，同一 `ERR_MODULE_NOT_FOUND` 让用例红）。

### 修法（本轮已在本 checkout 用同形状探针双向实测）

在判据文件里先自注册 server tsconfig，再做 `@/` 值导入：

```ts
import { register } from 'tsx/esm/api';
import { fileURLToPath } from 'node:url';
register({ tsconfig: fileURLToPath(new URL('../../../tsconfig.json', import.meta.url)) });
```

随后把 `@/` 值导入改成注册之后的 `await import('@/…')`（type-only 导入保持静态即可，esbuild 会擦除，不触发解析）。探针实测两次：`env -u TSX_TSCONFIG_PATH -u TSX_TS_CONFIG_PATH npx tsx --test <probe>` → `PROBE_OK function`、exit 0；`env TSX_TSCONFIG_PATH=server/tsconfig.json npx tsx --test <probe>` 同样 exit 0（自注册与 suite 形态的二次注册并存无害）。探针已删，工作树无残留。该形状与在飞任务 `gap-provider-session-artifact-test-tsconfig-self-registration`（AC-510）一致，同判据族的 AC-512 已用子进程探针形态落地（done）。

<!-- dedup-ref --> 机制去重（本轮）：`grep -rl '^goal_ac: AC-509' tasks/*.md` 只命中 `gap-session-disposal-coordinator`（done）——它是「更早修法没兜住」的证据，不是重复；在飞（todo/ready/needs-human）claim AC-509 的任务 0 命中。`task-granularity-advice.js --touches server/modules/providers/tests/session-disposal-coordinator.test.ts --touches server/modules/providers/tests/provider-runtime-contract.test.ts --json` 报 `peers: []`、`mentions: []`。同根因的在飞任务 `gap-provider-session-artifact-test-tsconfig-self-registration`（AC-510，ready）与 `gap-ac511-bare-tsx-launch-search-probe`（AC-511，ready）修的是另外两个判据文件，验收面各自独立；`provider-runtime-contract.test.ts` 的 LOC budget 会被它们各自重钉，故本任务落地时按合并后 develop 的实测语料重钉，RECORDED CHANGE 按并集追加。

## Plan

1. `server/modules/providers/tests/session-disposal-coordinator.test.ts`：保留 node 内置导入与 type-only 导入为顶层静态导入；新增静态 `import { register } from 'tsx/esm/api'` 与 `fileURLToPath`，在第一个 `@/` 值导入之前调用 `register({ tsconfig: new URL('../../../tsconfig.json', import.meta.url) })`，紧邻写一行注释说明「判据裸命令不传 --tsconfig，根 tsconfig 把 @/ 指到 src/*」。把 7 个 `@/` 值导入改为注册后的 `await import('@/…')`（顶层 await，ESM 合法）。
2. 五个 test 的名称、fixture、读数、断言全部原样保留（idle、active per-run、resident-host、host-close-failure、ordering）；本任务只修可执行性，不改判据证明的契约。
3. 不修改任何生产模块（`sessions.service.ts`、`session-disposal.coordinator.ts`、`session-host-manager.service.ts` 等）；策略实现已正确，改它们属于超范围。
4. `server/modules/providers/tests/provider-runtime-contract.test.ts`：按合并后 develop 的 provider 测试语料**实测**重钉 `PROVIDER_TEST_LOC_BUDGET`（不得猜、不得低于实测），按现有约定追加 RECORDED CHANGE 段落，写明本任务与增量行数；若两个在飞姊妹任务的 deltas 已合入，按并集计入。
5. 跑并记录：裸判据命令（清 env）、suite 形态、provider runtime contract 测试、`npm run typecheck`。`scripts/suite-duration-baseline.tsv` 已有本文件行，只有 gate 要求 reseal 时才动。
6. 落地前确认工作树里没有探针残留（本任务开始时的 `__tmp-register-probe.test.ts` 已删除），并确认 `git diff` 不含任何生产模块。

## AC

- [x] `env -u TSX_TSCONFIG_PATH -u TSX_TS_CONFIG_PATH npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` 在仓库根 exit 0，stdout 为 `tests 5 / pass 5 / fail 0`，且五个用例名分别证明 idle、active per-run、resident-host、host-close-failure 与 ordering。
- [x] 同一份文件在 suite 形态 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exit 0，`pass 5 / fail 0`（自注册不破坏既有 runner 形态）。
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0，LOC ratchet 对重钉后的 budget 成立，且 RECORDED CHANGE 段落逐字记录本任务的增量与新 budget。
- [x] `npm run typecheck` exit 0。
- [x] 非弱化：`git diff develop...HEAD -- server/modules/providers/tests/session-disposal-coordinator.test.ts` 只增加注册/动态导入/注释；五个用例的断言、fixture 与打印读数零删除；无 skip；生产模块零改动。

## Evidence

- AC1（裸判据命令，cwd=worktree 根 `/data/home/yale/work/claudecodeui-worktrees/gap-ac509-bare-tsx-disposal-coordinator-test`，`env -u TSX_TSCONFIG_PATH -u TSX_TS_CONFIG_PATH npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts`）：`ℹ tests 5 / ℹ pass 5 / ℹ fail 0`，exit 0。五个用例名逐字：`idle: single and bulk archive/delete share the one policy and publish one closed event`、`active per-run: both entry points refuse an owed run and leave its host untouched`、`resident host: both entry points release the process before the row moves`、`close failure: the identity survives and the failure is reported by both entry points`、`ordering: transcripts are removed after the host close and before the row mutation`。
- 修前基线（同一 worktree，未改文件）：裸命令 `ℹ tests 1 / ℹ pass 0 / ℹ fail 1`、`Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@/modules' …`、exit 1；suite 形态 `tests 5 / pass 5 / fail 0`、exit 0。
- 负控制（registration 承重）：把 `register({...})` 注释掉后裸命令复跑 ⇒ exit 1、`ERR_MODULE_NOT_FOUND`；`git show HEAD:<file>` 还原后同一命令 `tests 5 / pass 5 / fail 0`、exit 0，`git status --porcelain` 为空。
- 探针：机制探针 `__ac509_probe.mts` 在裸 env 与 `TSX_TSCONFIG_PATH=server/tsconfig.json` 两种形态下均打印 `PROBE_OK function object object`、exit 0；探针已删除，工作树无残留（`git status --porcelain` 空）。
- AC2（suite 形态）：`npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-disposal-coordinator.test.ts` ⇒ `ℹ tests 5 / ℹ pass 5 / ℹ fail 0`，exit 0。
- AC3（连带门 + ratchet）：合并 develop 后重跑 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` ⇒ `ℹ tests 10 / ℹ pass 10 / ℹ fail 0`，exit 0。`PROVIDER_TEST_LOC_BUDGET` 按合并后 develop 实测语料重钉 `105_872 → 105_904`（合并后 ratchet 实测 `provider test LOC 105904`；= develop 侧 AC-510 的 +16 与本任务 +16 的并集，105,872 + 32）；budget 注释保留 develop 侧 AC-510 RECORDED CHANGE 段落并追加本任务（2026-12-15, gap-ac509-bare-tsx-disposal-coordinator-test）段落，逐字记录 old→new 与增量来源。
- AC4（typecheck）：`npm run typecheck`（tsconfig.json + server/tsconfig.json + scripts/tsconfig.json）exit 0。
- AC5（非弱化读数）：`git diff develop...HEAD --stat`（合并 develop 后）只含两个判据/ratchet 文件（`provider-runtime-contract.test.ts` 14 +/-, `session-disposal-coordinator.test.ts` 32 +/-, 合计 +37/-9）；`session-disposal-coordinator.test.ts` 的 diff 只新增 `fileURLToPath`/`register` 导入、注册调用、说明注释与顶层动态导入，五个 test 的断言、fixture 与打印读数零删除；无 `skip`；`git diff -- <生产模块>` 为空（未改 `sessions.service.ts`、`session-disposal.coordinator.ts`、`session-host-manager.service.ts` 等）；根 `tsconfig.json` 与 `server/tsconfig.json` 均未改（未放宽别名映射）。
- merge-develop（2026-12-15）：`git merge --no-edit develop` 合入 16 个 develop 提交（含姊妹任务 AC-510 / AC-511 落地与 client-session-workspace-owner）；唯一冲突 `provider-runtime-contract.test.ts` 是两侧各追加 RECORDED CHANGE 注释并各自重钉 budget，按语义并集保留两条 delta 并以合并后实测语料 105,904 重钉，`git diff --name-only --diff-filter=U` 为空；合入后 AC1/AC2/AC3 判据命令与 `npm run typecheck` 全部复跑仍绿。
- ADR-007 暗轴：本任务只改判据文件的模块求值形状（自注册 server tsconfig + 顶层动态导入）与 provider 测试 LOC 预算读数，未触及架构分层。
该轴仍暗,理由:仅测试判据的模块求值形状变化，架构分层读数（L_D/L_G）无新增量，不适用本轴。

## DoD

判据字面量命令（无任何 tsx env 前缀、无 `--tsconfig` flag、无 wrapper）在仓库根 exit 0；同一份测试仍用真实 `sessionsService`、真实 `sessionHostManager` 与真实端口证明单会话和批量 archive/delete 走同一条处置策略，覆盖 idle / active per-run / resident-host / host-close-failure 四臂且不遗留 live run 或 host；suite 形态保持绿；provider 测试 LOC ratchet 以实测语料重钉（记录增量，不削弱）；typecheck 绿；`git diff develop...HEAD` 只含判据文件、ratchet 文件、duration baseline（仅当 reseal）与本任务文件。

## Touches

- tasks/gap-ac509-bare-tsx-disposal-coordinator-test.md
- server/modules/providers/tests/session-disposal-coordinator.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv

## Blocker

**2026-12-15T05:04:11.372Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 0/5，剩余未勾 5）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：134d9ad4-8ac7-478b-b78a-9a20d50b6c51
