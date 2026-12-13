---
id: gap-test-architecture-measurement-scope
title: P2 测试架构单独度量：1050 个单测 + 108 个 e2e spec 独立 archguard scope，不与生产图混合
status: ready
labels:
  - gap
  - P2
parent: null
children: []
extra:
  schema: execution
---
## Proposal

Archguard production scopes cover 1775 non-test TS/TSX files. The following are **not** in the graph:

- 1050 test files (`src/**/*.test.ts(x)` 453, `server/**/*.test.ts` 597)
- 108 Playwright specs under `e2e/`
- 142 script files under `scripts/` (mostly `.mjs` probes/harnesses)

That exclusion is correct for production architecture, but it leaves test/fixture coupling, duplicated setup, and e2e harness growth unmeasured. This task adds a **separate** test-architecture scope and report; it must not mix test entities into the production `shared`/`src`/`server` graph.

**Non-goals**: no test refactor in this task; no production graph change; no new threshold on test duplication yet (measure first); no e2e behavior change.

## Plan

1. Define test scope roots: unit tests (`src/**/*.test.ts(x)`, `server/**/*.test.ts`) and e2e (`e2e/**/*.ts`), with scripts as an optional separate tooling scope.
2. Add a deterministic runner that emits test-scope sourceFiles/entities/relations/duplicates/cycles to a separate artifact.
3. Report top test files by LOC/fan-out and duplicate groups (including fixture/harness copies); report e2e top specs separately.
4. Add a guard that production scope input does not include test/e2e files and vice versa; fail if scopes are mixed.
5. Run the runner twice; require stable output; record commands/artifacts.
6. Record anti-drift.

## AC

- [ ] AC1 **独立 test scope**：unit test scope 覆盖 1050 个测试文件（src 453 + server 597），e2e scope 覆盖 108 个 spec；贴 source glob、sourceFiles 与 entities/relations 读数。
- [ ] AC2 **与生产图隔离**：生产 `shared/src/server` scope 的 sourceFiles 不包含 `.test.`/`.spec.`/`e2e/`；测试 scope 不包含生产源码；加 guard 并贴正/负臂读数。
- [ ] AC3 **重复/harness 读数**：输出 test scope 的 duplicate groups 与 top 20 LOC/fan-out 文件；e2e 的 top 15 spec 单独列出；不得把测试重复解释为“测试随便写”。
- [ ] AC4 **可复现产物**：运行命令 exit 0，两次运行结果稳定；产物路径与 scope 配置写入任务证据；`.archguard` 临时产物不提交为源码。
- [ ] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-test-architecture-measurement-scope --merge-target develop` → `ANTI-DRIFT OK`；未改生产阈值。
- [ ] AC6 **失败路径**：若 archguard 不能解析测试/e2e 语法或 scope 混入生产文件，明确失败并记录；任务保持未完成，不得用“测试不属于架构”跳过。

## DoD

真实产出测试架构报告：

(a) unit test / e2e scope 的 source glob 与 sourceFiles；
(b) entities/relations/duplicates/cycles 读数；
(c) top LOC/fan-out 测试文件与 top e2e spec；
(d) 生产/测试 scope 隔离 guard 的正负臂；
(e) 两次运行稳定性与命令/产物路径；
(f) anti-drift 与阈值未改；
(g) 若解析失败或 scope 混入，完整错误与 follow-up。

## Touches

- scripts/archguard-test-architecture.mjs (new)
- scripts/archguard-test-architecture.test.mjs (new)
- tasks/gap-test-architecture-measurement-scope.md