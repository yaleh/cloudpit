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

- [ ] `env -u TSX_TSCONFIG_PATH -u TSX_TS_CONFIG_PATH npx tsx --test server/modules/providers/tests/session-disposal-coordinator.test.ts` 在仓库根 exit 0，stdout 为 `tests 5 / pass 5 / fail 0`，且五个用例名分别证明 idle、active per-run、resident-host、host-close-failure 与 ordering。
- [ ] 同一份文件在 suite 形态 `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/session-disposal-coordinator.test.ts` exit 0，`pass 5 / fail 0`（自注册不破坏既有 runner 形态）。
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` exit 0，LOC ratchet 对重钉后的 budget 成立，且 RECORDED CHANGE 段落逐字记录本任务的增量与新 budget。
- [ ] `npm run typecheck` exit 0。
- [ ] 非弱化：`git diff develop...HEAD -- server/modules/providers/tests/session-disposal-coordinator.test.ts` 只增加注册/动态导入/注释；五个用例的断言、fixture 与打印读数零删除；无 skip；生产模块零改动。

## DoD

判据字面量命令（无任何 tsx env 前缀、无 `--tsconfig` flag、无 wrapper）在仓库根 exit 0；同一份测试仍用真实 `sessionsService`、真实 `sessionHostManager` 与真实端口证明单会话和批量 archive/delete 走同一条处置策略，覆盖 idle / active per-run / resident-host / host-close-failure 四臂且不遗留 live run 或 host；suite 形态保持绿；provider 测试 LOC ratchet 以实测语料重钉（记录增量，不削弱）；typecheck 绿；`git diff develop...HEAD` 只含判据文件、ratchet 文件、duration baseline（仅当 reseal）与本任务文件。

## Touches

- tasks/gap-ac509-bare-tsx-disposal-coordinator-test.md
- server/modules/providers/tests/session-disposal-coordinator.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
