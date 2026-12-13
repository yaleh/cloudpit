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

- [ ] AC1 **预算脚本可运行**：复用/实现 `scripts/check-change-impact-budget.mjs`，输入 task id + merge target，输出 Work、owner-in、owner-out、i18n、owner-out 非 i18n 与通过/失败；贴命令与 sample 读数。
- [ ] AC2 **CI 强制**：CI workflow（PR + main）执行预算检查；贴 workflow 文件、job 与步骤；不得只在本地文档写命令。
- [ ] AC3 **正臂**：样本 `architecture-empty-state-scope-causes` 通过：owner-out 非 i18n = **0 ≤ 2**、i18n 手工维护 = **0**、完整性/生成器 green；贴完整矩阵行。
- [ ] AC4 **负臂可红**：合成任务含 3 个 owner-out 非 i18n 文件 → 检查 exit 1；手工改一个 locale bundle → 检查 exit 1；恢复后 exit 0；贴三次读数。
- [ ] AC5 **不改阈值/不回退**：`git diff` 不含样本代码回退；阈值未改；`anti-drift-touches-check.js --task gap-change-impact-budget-ci --merge-target develop` → `ANTI-DRIFT OK`。
- [ ] AC6 **失败路径**：若矩阵无法复现（commit 解析、Touches 缺失、i18n 来源不可判定），记录具体错误与 follow-up；任务保持未完成，不得静默通过。

## DoD

真实把变更影响预算接入 CI：

(a) 预算脚本、参数与 sample 矩阵；
(b) CI workflow 文件、job 与步骤；
(c) 正臂读数（owner-out 非 i18n=0、i18n 手工=0）；
(d) 负臂两条（3 个 owner-out 文件、手工 locale）失败读数与恢复；
(e) 阈值未改、样本未回退、anti-drift；
(f) 若无法复现，完整错误与 follow-up。

## Touches

- scripts/check-change-impact-budget.mjs (new)
- scripts/check-change-impact-budget.test.mjs (new)
- .github/workflows/change-impact-budget.yml (new)
- package.json
- tasks/gap-change-impact-budget-ci.md