---
id: gap-architecture-i18n-check-ci
title: P3 i18n --check 接入 CI：12 locale 由 catalog 生成，stale bundle 必须红
status: ready
labels:
  - gap
  - P3
parent: null
children: []
extra:
  schema: execution
---
## Proposal

The architecture i18n source is now a single catalog (`src/modules/i18n/architectureMessages.json`) with a deterministic generator (`scripts/generate-architecture-locales.mjs`). `--check` already passes locally, but nothing in CI enforces it. A future hand edit to one of the 12 locale bundles would silently reintroduce the 12-locale drift the budget task just closed.

This task wires `node scripts/generate-architecture-locales.mjs --check` into a repeatable check (package script + CI workflow) and proves the failure path: a stale bundle must turn the check red.

**Non-goals**: no catalog/re-translation; no locale value change; no runtime i18n change; no threshold change.

## Plan

1. Add a package script (e.g. `check:architecture-i18n`) that runs the generator with `--check`.
2. Add a CI workflow/job step (or extend the existing architecture/typecheck job) to run it on pull requests and main.
3. Add a failure-path test: copy a locale bundle, mutate one architecture value, run the check, assert non-zero and the drifted file name; restore.
4. Run the check on the clean tree; require exit 0; run the stale probe; require exit 1.
5. Record CI YAML, commands, and artifacts.
6. Record anti-drift.

## AC

- [ ] AC1 **package 入口**：`package.json` 增加 `check:architecture-i18n`（或等价明确命名）脚本，实际执行 `node scripts/generate-architecture-locales.mjs --check`；贴脚本定义与 exit 0。
- [ ] AC2 **CI 强制**：CI workflow（PR + main）执行该脚本；贴 workflow 文件、job 名与步骤；不得只在本地文档写命令。
- [ ] AC3 **失败路径可红**：临时改一个 locale 的 architecture 值 → 检查 exit 1，并打印 drifted bundle 路径；恢复后 exit 0；贴两次读数。
- [ ] AC4 **12 locale 全覆盖**：clean tree 检查输出 `architecture locales match the catalog (12 locales)`；12 个 bundle 均由 catalog 生成，无手工维护值。
- [ ] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-architecture-i18n-check-ci --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
- [ ] AC6 **失败路径**：若 CI 无法运行 Node/生成器，记录具体错误与替代 job；任务保持未完成，不得用“本地已绿”代替 CI。

## DoD

真实把 i18n `--check` 接入 CI：

(a) package script 定义与 clean-tree exit 0；
(b) CI workflow 文件、job 与步骤；
(c) stale bundle 失败读数与恢复后读数；
(d) 12 locale 覆盖输出；
(e) anti-drift 与阈值未改；
(f) 若 CI 不可用，完整错误与 follow-up。

## Touches

- package.json
- .github/workflows/architecture-guard.yml (new)
- scripts/generate-architecture-locales.mjs
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts
- tasks/gap-architecture-i18n-check-ci.md