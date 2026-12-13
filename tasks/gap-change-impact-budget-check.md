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

- [ ] AC1 **复现 provider fake 读数**：`node scripts/change-impact-budget.mjs --task gap-provider-fake-change-impact ...` 输出 Work=6、owner-out=3、测试钉=2（与任务完成记录一致）；贴命令与输出。
- [ ] AC2 **复现 architecture 样本读数**：对 `architecture-empty-state-scope-causes` 输出 Work=20、owner-in=8、i18n=12；贴命令与输出。
- [ ] AC3 **可配置、无硬编码任务**：owner 前缀/阈值通过参数或配置提供；脚本不 hardcode 上述任务 id 或 owner 路径；新增一个 fixture 任务可复用。
- [ ] AC4 **分类与错误路径单测**：`node --test scripts/change-impact-budget.test.mjs` exit 0；覆盖 owner 前缀、Touches 外文件不计入、测试钉/i18n/closed-set 分类、空 Touches/无 commit 的可读错误。
- [ ] AC5 **输出稳定**：同一输入重复运行输出逐字相同；`--json` 字段与表格字段一致；不依赖网络/环境。
- [ ] AC6 **矩阵记录**：把两个真实任务的复算表与本文矩阵对照，写进完成记录；任何数字不一致必须解释来源（不猜数）。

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
