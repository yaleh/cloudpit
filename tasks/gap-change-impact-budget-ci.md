---
id: gap-change-impact-budget-ci
title: P3 change-impact 预算接入 CI：owner-out 非 i18n ≤2、i18n 手工 0，正/负臂都可验证
status: ready
labels:
  - gap
  - P3
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-change-impact-budget-check
  - gap-architecture-i18n-check-ci
---
## Proposal

The architecture change-impact budget was audited manually and the sample task is now done, but the matrix is not enforced in CI. A future architecture change can again scatter files outside the owner boundary or hand-edit 12 locale bundles without a red check.

This task wires a deterministic change-impact budget check into CI using the existing matrix口径:

- Work = first-parent non-merge commits ∩ `## Touches`
- owner = `src/modules/architecture/**` + `server/modules/architecture/**`
- owner-out non-i18n ≤ 2
- i18n manual edits = 0 (catalog/generator source)
- architecture completeness/generator green

It depends on the script task `gap-change-impact-budget-check` and the i18n CI task; it must not change thresholds or revert the sample.

**Non-goals**: no new architecture feature; no threshold change; no sample revert; no manual locale edits; no full-suite rerun in the check itself.

## Plan

1. Reuse the deterministic matrix script from `gap-change-impact-budget-check`; expose a CI-friendly `--task` / `--baseline` mode.
2. Add a package script (e.g. `check:change-impact-budget`) and CI workflow job.
3. Define the two arms: sample task `architecture-empty-state-scope-causes` must pass; synthetic bad task with 3 owner-out non-i18n files must fail.
4. Add a second false-form: hand-edited locale bundle must fail; generated catalog state must pass.
5. Run clean sample → exit 0; bad arms → exit 1; restore.
6. Record anti-drift and threshold/sample evidence.

## AC

- [x] AC1 **预算脚本可运行**：复用/实现 `scripts/check-change-impact-budget.mjs`，输入 task id + merge target，输出 Work、owner-in、owner-out、i18n、owner-out 非 i18n 与通过/失败；贴命令与 sample 读数。
- [x] AC2 **CI 强制**：CI workflow（PR + main）执行预算检查；贴 workflow 文件、job 与步骤；不得只在本地文档写命令。
- [x] AC3 **正臂**：样本 `architecture-empty-state-scope-causes` 通过：owner-out 非 i18n = **0 ≤ 2**、i18n 手工维护 = **0**、完整性/生成器 green；贴完整矩阵行。
- [x] AC4 **负臂可红**：合成任务含 3 个 owner-out 非 i18n 文件 → 检查 exit 1；手工改一个 locale bundle → 检查 exit 1；恢复后 exit 0；贴三次读数。
- [x] AC5 **不改阈值/不回退**：`git diff` 不含样本代码回退；阈值未改；`anti-drift-touches-check.js --task gap-change-impact-budget-ci --merge-target develop` → `ANTI-DRIFT OK`。
- [x] AC6 **失败路径**：若矩阵无法复现（commit 解析、Touches 缺失、i18n 来源不可判定），记录具体错误与 follow-up；任务保持未完成，不得静默通过。

## DoD

真实把变更影响预算接入 CI：

(a) 预算脚本、参数与 sample 矩阵；
(b) CI workflow 文件、job 与步骤；
(c) 正臂读数（owner-out 非 i18n=0、i18n 手工=0）；
(d) 负臂两条（3 个 owner-out 文件、手工 locale）失败读数与恢复；
(e) 阈值未改、样本未回退、anti-drift；
(f) 若无法复现，完整错误与 follow-up。

## 验证记录

**交付**：commit `464154ec9`（`scripts/check-change-impact-budget.mjs`、`scripts/check-change-impact-budget.test.mjs`、`.github/workflows/change-impact-budget.yml`、`package.json`）；`git merge --no-edit develop` → merge commit `8cc41ed5d`。

**预算口径**：owner 固定为 `src/modules/architecture/**` + `server/modules/architecture/**`；Work = 非 merge commits ∩ `## Touches` 减 bookkeeping；owner-out 非 i18n ≤ 2；i18n manual = 0。阈值写成脚本常量（`MAX_OWNER_OUT_NON_I18N = 2`、`MAX_I18N_MANUAL = 0`），CLI 不提供放宽开关；测试只在 `evaluateBudget` 上显式覆盖数字，用于夹具。

**范围口径（明示）**：`--task <id> --merge-target <rev>` 以 `merge-base(rev, tip)` 为 base 计算任务分支自身增量；`--base/--tip` 显式钉住历史读数（样本行）；`--baseline` 跑提交内的 `BASELINE`（样本 pinned SHA）+ 树级生成 i18n 读数。i18n manual 是**树级**读数：被检出的 12 个 bundle 必须等于 catalog 的渲染结果；因此历史 range 也能判定当前 i18n 来源，任何手工改 bundle 都会红。生成器只管理各 bundle 的 `architecture` 子树；`tabs.architecture` 之类不在生成面（实测改它不红，改 `architecture.title` 才红）。

### AC1 — 预算脚本可运行

```
$ node scripts/check-change-impact-budget.mjs --task architecture-empty-state-scope-causes \
    --merge-target develop --base '510271d91^' --tip 510271d91
task: architecture-empty-state-scope-causes
base: f2c9a6e701c08ec9a69b405e86ca4cb5bb7519ef (tasks: architecture-empty-state-scope-causes todo→ready（promotion-driver 机械晋升）)
tip: 510271d91527f32e5998d2af0a813b579212f424 (fix(architecture): explain an empty canvas from the view-scoped hidden reading)
commits: 1 non-merge commit(s)
work: 20
owner-in: 8
owner-out: 12 (i18n 12, non-i18n 0)
test-pins: 2
i18n manual: 0
budget: PASS
i18n: architecture locales match the catalog (12 locales)
RESULT: PASS — 1 task row(s), i18n generated
EXIT=0
```

`--merge-target` 的派生路径（base = fork point）另有夹具测试断言。

### AC2 — CI 强制

`.github/workflows/change-impact-budget.yml`（new）：触发 `pull_request` + `push: branches: [main]`；job `architecture-budget`（`runs-on: ubuntu-latest`）；步骤：`Checkout`（`actions/checkout@v6`，`fetch-depth: 0` —— baseline 按 SHA 钉样本落地 commit，`persist-credentials: false`）→ `Set up Node.js`（`actions/setup-node@v6`，node 22）→ `Architecture change-impact budget (sample row + generated i18n)`（`run: npm run check:change-impact-budget`）。

`package.json`：`"check:change-impact-budget": "node scripts/check-change-impact-budget.mjs --baseline"`。无 `npm ci`：检查只 import node 内置模块与两个既有 dependency-free 脚本。

### AC3 — 正臂（`--baseline`）

```
task: architecture-empty-state-scope-causes
base: f2c9a6e701c08ec9a69b405e86ca4cb5bb7519ef (tasks: architecture-empty-state-scope-causes todo→ready（promotion-driver 机械晋升）)
tip: 510271d91527f32e5998d2af0a813b579212f424 (fix(architecture): explain an empty canvas from the view-scoped hidden reading)
commits: 1 non-merge commit(s)
work: 20
owner-in: 8
owner-out: 12 (i18n 12, non-i18n 0)
test-pins: 2
i18n manual: 0
budget: PASS
i18n: architecture locales match the catalog (12 locales)
RESULT: PASS — 1 task row(s), i18n generated
EXIT=0
```

矩阵行：Touches 22 / Actual∩Touches 20 / Work 20 / owner-in 8 / owner-out 12 / test-pins 2 / i18n 12 / owner-out 非 i18n **0 ≤ 2**。生成器：`node scripts/generate-architecture-locales.mjs --check` → `architecture locales match the catalog (12 locales)`，exit 0。完整性：`npx vitest run src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` → 10 passed / 0 fail，exit 0（该判据自身也跑生成器 `--check`）。

### AC4 — 负臂读数

临时 git 夹具（1 个 owned + 3 个 owner-out 非 i18n）：

```
=== 3 个 owner-out 非 i18n ===
owner-out: 3 (i18n 0, non-i18n 3)
budget: FAIL (owner-out non-i18n 3 > 2)
RESULT: FAIL — 1 task row(s) out of budget
EXIT=1

=== 2 个（同夹具正对照）===
owner-out: 2 (i18n 0, non-i18n 2)
budget: PASS
EXIT=0
```

手工 locale 负臂（真实 worktree 的 `de/common.json`，改生成子树里的 `architecture.title`）：

```
=== 手工改 architecture.title ===
i18n manual: 1
budget: FAIL (i18n manual 1 > 0)
RESULT: FAIL — 1 task row(s) out of budget, i18n bundles stale
EXIT=1

=== 逐字节恢复（sha256 717b247f…b66024 → 717b247f…b66024）===
i18n manual: 0
budget: PASS
RESULT: PASS — 1 task row(s), i18n generated
EXIT=0
```

同一失败路径也进了测试：`node --test scripts/check-change-impact-budget.test.mjs` → 11 passed / 0 fail，覆盖 2 个 owner-out 通过、3 个失败、手工 bundle 红/恢复绿、`--merge-target` 派生、`--json` 与表格一致。

### AC5 — 不改阈值/不回退

`git diff --name-only develop...HEAD` = 4 文件（`scripts/check-change-impact-budget.mjs`、`scripts/check-change-impact-budget.test.mjs`、`.github/workflows/change-impact-budget.yml`、`package.json`），全部在 `## Touches`；无样本代码回退；既有 `scripts/change-impact-budget.mjs` 未改，阈值常量 `MAX_OWNER_OUT_NON_I18N = 2` / `MAX_I18N_MANUAL = 0` 未改。`anti-drift-touches-check.js --task gap-change-impact-budget-ci --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-change-impact-budget-ci — 4 actual file(s), all within declared Touches (5 glob(s))`，exit 0。`npm run typecheck`（三配置）exit 0。

### AC6 — 失败路径

```
$ node scripts/check-change-impact-budget.mjs --task no-such-task
check-change-impact-budget: task file not found: .../tasks/no-such-task.md        EXIT=2
$ node scripts/check-change-impact-budget.mjs --task architecture-empty-state-scope-causes --base HEAD --tip HEAD
check-change-impact-budget: no non-merge commits in range HEAD..HEAD              EXIT=2
```

`i18n 来源不可判定`（catalog 缺失 / catalog locale 集合与磁盘目录不一致）与空 `## Touches` 也都在测试里断言 exit 2、stderr 具名，不静默通过。baseline 钉的 SHA 若不在检出历史（浅克隆），`git` 解析同样以 exit 2 具名失败；workflow 用 `fetch-depth: 0` 保证历史存在。未出现无法复现而需 follow-up 的情况。

**ADR-007**

该轴仍暗,理由:本任务只新增 scripts/CI 预算门与测试，不改变模块分层或依赖边，故无 L_D/L_G 读数。

## Touches

- scripts/check-change-impact-budget.mjs (new)
- scripts/check-change-impact-budget.test.mjs (new)
- .github/workflows/change-impact-budget.yml (new)
- package.json
- tasks/gap-change-impact-budget-ci.md