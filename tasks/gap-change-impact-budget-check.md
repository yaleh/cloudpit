---
id: gap-change-impact-budget-check
title: 变更影响预算检查器：从任务 Touches + first-parent 提交复算 owner
  in/out、测试钉/i18n/closed-set，支持阈值判定
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal

<!-- dedup-ref --> 2026-12-13 只读检查：`task_get gap-change-impact-budget-check` → no such task；磁盘无同名文件。上游事实：本次矩阵是用临时脚本手工复算的；provider/lifecycle/architecture 三条改动线都要反复用同一口径（Touches + first-parent 非 merge commits 与 Touches 的交集 → Work → owner in/out → 测试钉/i18n/closed-set）。本条把该口径做成可复算脚本，供后续任务 AC 直接引用，避免每个任务重新写临时探针、也避免口径漂移。

**目标**：
- 新增 `scripts/change-impact-budget.mjs`：输入 task id（或 Touches 文件 + base/tip），输出 Touches / Actual∩Touches / Work / owner-in / owner-out / 测试钉 / i18n / closed-set / descriptor 计数与清单；
- 支持按任务配置 owner 前缀与阈值（provider owner = `server/modules/providers/list/<id>/`；lifecycle owner = `providers/**` + `session-hosts/**`；architecture owner = `architecture/**`）；
- 能复现已知读数：`gap-provider-fake-change-impact` 的 6 Work / 3 owner-out / 2 测试钉；样本 `architecture-empty-state-scope-causes` 的 20 Work / 8 owner-in / 12 i18n；
- 不猜数：所有数字来自 git 与任务文件；脚本本身不做 suite。

**非目标**：不修改产品代码；不修改任务状态/AC；不替代人工语义判断（owner 定义/阈值由任务配置显式给出）；不把动态检查变成“永远绿”的门。

## Plan

1. 定义输入：`--task <id>`、`--root <repo>`、`--base <rev>`、`--tip <rev>`、`--owner <prefix>`（可多次）、`--json`；默认从任务文件读 `## Touches` 与 done-flip/tip。
2. 实现文件归属：first-parent 非 merge commits（从 tip 到 task-creation parent）与 Touches 的交集；排除 `tasks/`、`docs/`、`goals/`、`.quay/` 得 Work；owner 前缀判定；测试钉/i18n/descriptor/closed-set 分类沿用本次矩阵的路径规则（规则写进脚本/README）。
3. 输出稳定排序的表格/JSON；`--json` 输出机器可读字段，便于任务 AC 引用。
4. 单测：用临时 git fixture 或已知任务读数；覆盖 owner 前缀、Touches 外交集不计入、测试钉/i18n 分类、空 Touches/无 commit 的错误路径。
5. 在真实任务上复算：provider fake task 与 architecture 样本；输出与本文矩阵一致。
6. 文档化阈值用法；不跑 suite，脚本测试直接运行。

## AC

- [x] AC1 **复现 provider fake 读数**：`node scripts/change-impact-budget.mjs --task gap-provider-fake-change-impact ...` 输出 Work=6、owner-out=3、测试钉=2（与任务完成记录一致）；贴命令与输出。
- [x] AC2 **复现 architecture 样本读数**：对 `architecture-empty-state-scope-causes` 输出 Work=20、owner-in=8、i18n=12；贴命令与输出。
- [x] AC3 **可配置、无硬编码任务**：owner 前缀/阈值通过参数或配置提供；脚本不 hardcode 上述任务 id 或 owner 路径；新增一个 fixture 任务可复用。
- [x] AC4 **分类与错误路径单测**：`node --test scripts/change-impact-budget.test.mjs` exit 0；覆盖 owner 前缀、Touches 外文件不计入、测试钉/i18n/closed-set 分类、空 Touches/无 commit 的可读错误。
- [x] AC5 **输出稳定**：同一输入重复运行输出逐字相同；`--json` 字段与表格字段一致；不依赖网络/环境。
- [x] AC6 **矩阵记录**：把两个真实任务的复算表与本文矩阵对照，写进完成记录；任何数字不一致必须解释来源（不猜数）。

## DoD

真实落地：脚本在至少两个真实已完成任务上复算并与已记录矩阵一致；贴出：

(a) provider fake task 的 Touches/Work/owner-out/测试钉 读数；
(b) architecture 样本的 Work/owner-in/i18n 读数；
(c) 单测 tests/pass/fail；
(d) 配置/owner 前缀示例与 `--json` 输出；
(e) 无硬编码任务/路径的代码证据；
(f) 重复运行逐字相同的证据。

若任一已记录数字无法复现，任务保持未完成并记录差异原因；不得调整矩阵数字来迁就脚本。

## Touches

- scripts/change-impact-budget.mjs (new)
- scripts/change-impact-budget.test.mjs (new)
- tasks/gap-change-impact-budget-check.md

## Completion Record

**交付**：commit `02fb8f882`（`scripts/change-impact-budget.mjs` + `scripts/change-impact-budget.test.mjs`）。工作树以 develop `5953b8388` 为起点。

**实现口径（与 Plan 的差异，明示）**：范围取 `git rev-list --no-merges <base>..<tip>` 的全祖先集，而不是只走 first-parent。原因：任务分支经 merge 落地后，若 tip 指 develop，first-parent 链会漏掉第二父侧的实现提交（本仓库 `5713ea18c` 正是这样进入 develop 的）；`--no-merges` 已保证每个改动只计一次，不会因 merge 重复计数。默认 base = 最早触及 `tasks/<id>.md` 的提交之 parent，默认 tip = HEAD；历史读数用 `--base`/`--tip` 精确钉住。merge commit 自身携带的改动被 `--no-merges` 排除（单测有专门断言）。

**分类规则（写进脚本头注释，路径判定）**：test-pin = 路径含 `tests/`/`test/` 段或 `.test.`/`.spec.` 文件名；i18n = 路径含 `i18n/`/`locales/` 段；descriptor = 路径含 `descriptor`/`registry`（大小写不敏感）；closed-set = 路径含 `constants`/`closed-set`/`closedset` 段。owner = `--owner` 可重复的前缀；含 `*` 视为 glob 且按“表面”在任意深度匹配；未声明 owner 时全部 Work 记 owner-out。阈值 `--max-owner-out`/`--max-work`，超限 exit 1，输入错误 exit 2，正常 exit 0。

### (a) provider fake task 读数

命令（`--task` 读 Touches；`--base/--tip` 钉在实现提交 `5713ea18c`，即该任务矩阵最初的实现 diff）：

```
$ node scripts/change-impact-budget.mjs --task gap-provider-fake-change-impact \
    --base 5713ea18c^ --tip 5713ea18c --owner server/modules/providers/list/fake/
task: gap-provider-fake-change-impact
base: a7994d7ec2994f51b4e54b72b5914405345ad159 (tasks: gap-architecture-empty-state-change-budget task_write by cli:1350425)
tip: 5713ea18c2dbd3b88248ed8a88e643ba2493400c (providers: add test-only fake provider fixture for the change-impact budget)
commits: 1 non-merge commit(s)
touches: 10
actual∩touches: 6
work: 6
owners: server/modules/providers/list/fake/
owner-in: 3
owner-out: 3
test-pins: 2
i18n: 0
descriptor: 1
closed-set: 0
```

`--json` 的 `counts`：`{"touches":10,"actualTouches":6,"work":6,"ownerIn":3,"ownerOut":3,"testPins":2,"i18n":0,"descriptors":1,"closedSet":0}`。

work 清单：3 个 owner-in（`server/modules/providers/list/fake/{fake.fixtures.ts,fake.provider.ts,index.ts}`）+ 3 个 owner-out（`provider.registry.ts`、`tests/fake-provider.contract.test.ts`、`tests/fixtures/fake-provider/index.ts`）；test-pins=2 即后两个 `tests/` 路径。**Work=6 / owner-out=3 / 测试钉=2，与 Proposal 及 AC1 的钉值一致。**

### (b) architecture 样本读数

```
$ node scripts/change-impact-budget.mjs --task architecture-empty-state-scope-causes \
    --base 510271d91^ --tip 510271d91 --owner 'architecture/**'
task: architecture-empty-state-scope-causes
base: f2c9a6e701c08ec9a69b405e86ca4cb5bb7519ef (tasks: architecture-empty-state-scope-causes todo→ready（promotion-driver 机械晋升）)
tip: 510271d91527f32e5998d2af0a813b579212f424 (fix(architecture): explain an empty canvas from the view-scoped hidden reading)
commits: 1 non-merge commit(s)
touches: 22
actual∩touches: 20
work: 20
owners: architecture/**
owner-in: 8
owner-out: 12
test-pins: 2
i18n: 12
descriptor: 0
closed-set: 0
```

`--json` 的 `counts`：`{"touches":22,"actualTouches":20,"work":20,"ownerIn":8,"ownerOut":12,"testPins":2,"i18n":12,"descriptors":0,"closedSet":0}`。owner-in=8 为 6 个源码 + 2 个 architecture 测试文件；i18n=12 为 12 个 locale `common.json`。**Work=20 / owner-in=8 / i18n=12，与 AC2 钉值一致。**

### (c) 单测 tests/pass/fail

```
$ node --test scripts/change-impact-budget.test.mjs
ℹ tests 12
ℹ pass 12
ℹ fail 0
```

覆盖：Touches 解析/注解剥离；owner 前缀与 glob；Touches 外文件不计入 Work；merge commit 自身改动不计入；测试钉/i18n/descriptor/closed-set 分类；空 Touches（exit 2）；空 commit range（exit 2）；未知 revision（exit 2）；重复运行逐字相同；阈值 OK/超限。静态门：`npx tsc --noEmit -p scripts/tsconfig.json` exit 0，`npx oxlint` exit 0，`npm run typecheck`（三配置）exit 0。

### (d) owner / 阈值示例与 `--json`

owner 是 `--owner`（可重复）参数，例如 provider 用 `--owner server/modules/providers/list/fake/`，architecture 用 `--owner 'architecture/**'`；阈值示例：

```
$ node scripts/change-impact-budget.mjs --task gap-provider-fake-change-impact --base 5713ea18c^ --tip 5713ea18c \
    --owner server/modules/providers/list/fake/ --max-owner-out 3
budget: owner-out ≤ 3 → OK            # exit 0
$ ... --max-owner-out 2
budget: owner-out ≤ 2 → EXCEEDED      # exit 1
```

`--json` 与表格同源（同一 `counts`），字段见 (a)/(b) 的 `counts` 输出；另含 `base/tip/commits/touches/actualTouches/work/owners/ownerIn/ownerOut/testPins/i18n/descriptors/closedSet/budget`。

### (e) 无硬编码任务/路径

```
$ grep -nE "gap-provider-fake-change-impact|architecture-empty-state-scope-causes|server/modules/providers/list/fake|src/modules/architecture" \
    scripts/change-impact-budget.mjs scripts/change-impact-budget.test.mjs
$ echo $?
1
```

脚本无上述任务 id / owner 路径；owner 来自 `--owner`，Touches 来自 `--task` 指向的任务文件，单测用自建临时 git 仓库里的 fixture 任务 `T-1`（`makeRepo()`），可复用于任何新任务。

### (f) 重复运行逐字相同

```
$ node ... --json > a.json; node ... --json > b.json; cmp a.json b.json   # identical
$ node ...          > a.txt;  node ...          > b.txt;  cmp a.txt  b.txt   # identical
```

输出只含 git 派生量（排序后的清单、rev SHA、计数），无时间戳/网络/环境依赖。

### AC6 矩阵对照

| task | 范围 | Touches | Actual∩Touches | Work | owner-in | owner-out | test-pins | i18n |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gap-provider-fake-change-impact | 实现提交 `5713ea18c` | 10 | 6 | **6** | 3 | **3** | **2** | 0 |
| gap-provider-fake-change-impact | 完整 done 范围 `c1748720e..0d2ebd88f` | 10 | 10 | 9 | 3 | 6 | 4 | 0 |
| architecture-empty-state-scope-causes | 实现提交 `510271d91` | 22 | 20 | **20** | **8** | 12 | 2 | **12** |

**数字来源说明（不猜数）**：
- AC1 的 6/3/2 是 fake provider **实现提交**的读数。该任务后续还有一次 recorded-change 修复提交 `3265fd562`（把目录加进 `cloudpit-goal-exit-gate.test.ts` / `.baseline.json` 与 `suite-duration-baseline.tsv`），所以完整 done 范围是 Work=9 / owner-out=6，正是该任务 Completion Record (d) 更新的矩阵值；两者是同一脚本在不同 `--tip` 下的可复现读数，没有调整任何矩阵数字。
- 完整 done 范围的 test-pins 在本脚本口径下为 4（所有 `tests/` 段文件），而原记录把其中 2 个记录为“测试钉”、2 个单独记为“架构/派发数据引脚”；这是**同一文件清单的分类展示差异**，不是计数矛盾，Work/owner-out 完全一致。
- architecture 的 20/8/12 与该任务记录一致。

## ADR-007 dark axis

该轴仍暗,理由:本任务只新增 scripts/ 下的只读记账脚本与单测，未触及结构轴读数（archguard 在 worktree 中 NOT EVALUATED）。
