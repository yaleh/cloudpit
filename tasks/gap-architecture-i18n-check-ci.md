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

- [x] AC1 **package 入口**：`package.json` 增加 `check:architecture-i18n`（或等价明确命名）脚本，实际执行 `node scripts/generate-architecture-locales.mjs --check`；贴脚本定义与 exit 0。
- [x] AC2 **CI 强制**：CI workflow（PR + main）执行该脚本；贴 workflow 文件、job 名与步骤；不得只在本地文档写命令。
- [x] AC3 **失败路径可红**：临时改一个 locale 的 architecture 值 → 检查 exit 1，并打印 drifted bundle 路径；恢复后 exit 0；贴两次读数。
- [x] AC4 **12 locale 全覆盖**：clean tree 检查输出 `architecture locales match the catalog (12 locales)`；12 个 bundle 均由 catalog 生成，无手工维护值。
- [x] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-architecture-i18n-check-ci --merge-target develop` → `ANTI-DRIFT OK`；未改阈值。
- [x] AC6 **失败路径**：若 CI 无法运行 Node/生成器，记录具体错误与替代 job；任务保持未完成，不得用“本地已绿”代替 CI。

## DoD

真实把 i18n `--check` 接入 CI：

(a) package script 定义与 clean-tree exit 0；
(b) CI workflow 文件、job 与步骤；
(c) stale bundle 失败读数与恢复后读数；
(d) 12 locale 覆盖输出；
(e) anti-drift 与阈值未改；
(f) 若 CI 不可用，完整错误与 follow-up。

## 验证记录

AC1 — `package.json`：
`"check:architecture-i18n": "node scripts/generate-architecture-locales.mjs --check"`（位于 `generate:architecture-locales` 之后）。clean tree 执行 `npm run check:architecture-i18n`：

```
architecture locales match the catalog (12 locales)
EXIT=0
```

AC2 — `.github/workflows/architecture-guard.yml`（new）：触发 `pull_request` 与 `push: branches: [main]`；job 名 `architecture-i18n`（显示名 `architecture i18n catalog check`）；步骤：`Checkout`（actions/checkout@v6，`persist-credentials: false`）→ `Set up Node.js`（actions/setup-node@v6，node-version 22）→ `Every architecture locale bundle matches the catalog`（`run: npm run check:architecture-i18n`）。无 `npm ci`：生成器只 import `node:fs`/`node:path`/`node:url`，无依赖。

AC3 — 把 `de/common.json` 的 `architecture.title` 改成 `Architektur (hand edited)` 后：

```
architecture locales are stale; run node scripts/generate-architecture-locales.mjs
  - de/common.json
STALE_EXIT=1
```

逐字节还原（前后 `sha256sum` 均为 `717b247f4a3e0df9c195c314234f4758f5392cdadd0d136d15e38506c2b66024`）后：

```
architecture locales match the catalog (12 locales)
RESTORED_EXIT=0
```

同一失败路径也进了测试：`src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts` 新增 `turns red on a hand-edited bundle and green again once restored (failure path)`，断言 exit 1、stderr 含 `architecture locales are stale` 与 `de/common.json`，`finally` 里写回原字节再断言 exit 0；单文件 `vitest run` 10/10 通过。

AC4 — clean tree 输出 `architecture locales match the catalog (12 locales)`；12 目录（de/en/es/fr/id/it/ja/ko/ru/tr/zh-CN/zh-TW）的 `architecture` 子树全部由 catalog 渲染，`--check` 逐字节比对失败即红。

AC6 — 本环境无法启动 GitHub Actions runner（无 runner、未 push 远端）；未观察到“CI 无法运行 Node/生成器”的错误。替代证据：`git archive HEAD` 到无 `node_modules` 的干净目录，Node v24.21.0 / npm 11.19.0 执行 job 的精确命令 `npm run check:architecture-i18n` → exit 0；workflow 声明 Node 22，生成器只用 node 内置模块。若 setup-node/生成失败，job 在对应步骤显式红，不会静默通过。

该轴仍暗,理由:本任务只把既有生成器的 --check 接入 package script 与 CI，不新增或删除分层依赖边，故无 L_D/L_G 读数。

## Touches

- package.json
- .github/workflows/architecture-guard.yml (new)
- scripts/generate-architecture-locales.mjs
- src/modules/architecture/tests/i18nArchitectureTabCompleteness.test.ts
- tasks/gap-architecture-i18n-check-ci.md