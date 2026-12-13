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

- [x] AC1 **独立 test scope**：unit test scope 覆盖 1050 个测试文件（src 453 + server 597），e2e scope 覆盖 108 个 spec；贴 source glob、sourceFiles 与 entities/relations 读数。
- [x] AC2 **与生产图隔离**：生产 `shared/src/server` scope 的 sourceFiles 不包含 `.test.`/`.spec.`/`e2e/`；测试 scope 不包含生产源码；加 guard 并贴正/负臂读数。
- [x] AC3 **重复/harness 读数**：输出 test scope 的 duplicate groups 与 top 20 LOC/fan-out 文件；e2e 的 top 15 spec 单独列出；不得把测试重复解释为“测试随便写”。
- [x] AC4 **可复现产物**：运行命令 exit 0，两次运行结果稳定；产物路径与 scope 配置写入任务证据；`.archguard` 临时产物不提交为源码。
- [x] AC5 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-test-architecture-measurement-scope --merge-target develop` → `ANTI-DRIFT OK`；未改生产阈值。
- [x] AC6 **失败路径**：若 archguard 不能解析测试/e2e 语法或 scope 混入生产文件，明确失败并记录；任务保持未完成，不得用“测试不属于架构”跳过。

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

## Verification (2026-12-13)

Worktree `claudecodeui-worktrees/gap-test-architecture-measurement-scope`, branch `task/gap-test-architecture-measurement-scope`, ArchGuard `@yalehwang/archguard` 0.1.45 (plugin npm cache), Node 24. Per the global-pin rule the readings below were re-measured **after merging develop** (41 commits landed while this branch was in flight): the delivered tree has 2 more server unit tests than the filing-time base `8c8b916e2`. The numbers marked "filing-time" are the task premise; "delivered tree" is what fan-in will land. The production cross-check reads the main checkout's ignored `.archguard/query` artifact; only counts are reported (no timestamps), so the report stays byte-identical across runs.

Runner commands (both exit 0) on the merged tree:

```
node scripts/archguard-test-architecture.mjs --root "$PWD" \
  --archguard-root /home/yale/.claude/plugins/npm-cache/node_modules/@yalehwang/archguard \
  --archguard-dir /data/home/yale/work/claudecodeui/.archguard \
  --out tmp/archguard-test-architecture/final-c.json --json
# identical second run -> final-d.json
```

### AC1 — independent test scopes

- unit globs: `src/**/*.test.ts`, `src/**/*.test.tsx`, `server/**/*.test.ts`; **delivered tree sourceFiles=1052** (src **453** + server **599**), entities=**189**, relations=**7681**.
- Filing-time base was **1050** (src 453 + server 597); the develop merge added `server/modules/providers/tests/provider-shared-normalization.test.ts` and `server/shared/tests/provider-test-manifest.test.ts`, which the scope discovers automatically. The AC's 1050 is the filing snapshot; the scope covers every unit test file on the delivered tree.
- e2e globs: `e2e/**/*.ts`; **sourceFiles=108**, entities=**21**, relations=**571**.
- tooling globs (optional, `--include-tooling`): `scripts/**/*.mjs`, 141 files — see AC6 (ArchGuard parse limitation recorded, not skipped).
- entity/relation digests are in the artifact; entity ids and relation ids are also the stability signal re-checked by the second run.

### AC2 — isolation from the production graph

- production filesystem scope (`shared/`, `src/`, `server/`; ts/tsx/js/jsx, declarations and test/spec names excluded): **sourceFiles=1780** (delivered tree; filing-time base 1777), **testOrSpecFiles=0**.
- ArchGuard production manifest (`shared 7911e2cb`, `src 93e0a992`, `server bcc56acf`): sourceFiles **21 + 876 + 838 = 1735**, **testOrSpecFiles=0**.
- guard positive arm: `ok=true`, checkedScopes `{unit:1052, e2e:108}`, checkedProduction=1780, violations=0.
- guard negative arms (`node --test scripts/archguard-test-architecture.test.mjs`, 14 pass):
  - a production file injected into the unit list → violation with `scope:unit`;
  - a unit test injected into the production list → violation with `scope:production`;
  - a production ArchGuard manifest carrying `src/App.test.ts` → CLI exit 1 `production-scope-contaminated`.
- The filing-time premise said 1775 non-test TS/TSX; the measured filesystem count at filing time was 1769 TS/TSX (1777 including 8 JS/JSX), now 1780 all-ext on the delivered tree. The isolation reading is unaffected: zero test/spec/e2e files on the production side.

### AC3 — duplicate / harness readings

Duplicate thresholds `minStatements=6`, `minTokens=50`, `includeTests=true`. The duplicate groups and top lists are unchanged between the filing-time base and the delivered tree (the 2 added tests introduce no duplicate group and no top-20/top-15 entry).

- unit duplicate groups: **146**. Largest: `nodeFetch` ×32 copies (savable 1271 lines; debug-agent + mcp-gateway tests), `withAuditDb`/`withIsolatedDatabase` ×21 (400), `parseToolResult` ×17 (320), `createFakeProcess` ×5 (168).
- e2e duplicate groups: **89**. Largest: `warmClientStartup` ×15 (700), `ensureSignedIn` ×12 (429), `createAccount` ×19 (360), `fetchWithin` ×19 (252).
- unit top 20 by LOC: architectureTab.test.tsx 7635, architecture-routes.test.ts 2773, session-ask-decision-digest.test.ts 2583, quay.service.test.ts 2459, CockpitCard.test.tsx 2382, transcriptScrollOwnership.test.tsx 2080, claude-resident-addressable.test.ts 2058, cockpitCardController.test.ts 1933, mcp-session-lifecycle.test.ts 1707, claude-sessions.test.ts 1703, CockpitStage.test.tsx 1687, claude-resident-reconcile.test.ts 1670, debug-agent-external-write.test.ts 1654, voice-realtime-uplink-vad-seam.test.ts 1624, voice-realtime-scripted-scenarios.test.ts 1615, semanticZoomLayout.test.ts 1585, dsh-real-app-acceptance.test.ts 1577, server-import-cycle-budget.test.ts 1559, debug-agent-host-driver.test.ts 1511, mcp-english-only.test.ts 1511.
- unit top fan-out: in-scope fanOut is at most 1 (only the voice `*.false-forms.test.ts` files import sibling `*.test.ts`); largest externalImports are architectureTab.test.tsx 39, voiceErrorMessages.test.tsx 27, dsh-real-app-acceptance.test.ts 26, mcp-gateway-wiring.test.ts 24.
- e2e top 15 by LOC: architecture-canvas-layout.spec.ts 7461, transcript-follow.spec.ts 3541, activity-dock-truthful.spec.ts 2170, voice-realtime-intent-control.spec.ts 1857, mobile-workspace-composer-layout.spec.ts 1856, voice-realtime-upload-fixture.spec.ts 1847, voice-realtime-continuous-experience.spec.ts 1738, resident-ui-layout.spec.ts 1608, voice-realtime-composer-embedded.spec.ts 1563, voice-output-e2e-harness.spec.ts 1405, voice-dashscope-written.spec.ts 1392, resident-running-view.spec.ts 1387, voice-realtime-segmented-replay-20261012.spec.ts 1337, resident-status-bar.spec.ts 1287, voice-error-messages.spec.ts 1247.
- e2e top fan-out: voice-realtime-continuous-experience 4, voice-output-e2e-harness 3, voice-realtime-silence-tail-suppression 3, voice-realtime-upload-fixture 2, voice-realtime-composer-embedded 2.
- cycles: unit 0 (8 in-scope edges), e2e 0 (52 in-scope edges) — the harness imports are a DAG at file granularity in this tree.
- Interpretation: these are shared harness/setup copies (nodeFetch, ensureSignedIn, database wrappers). They are recorded as a measured maintenance/coupling cost to review, not as permission to write tests casually.

### AC4 — reproducible artifact

- Artifacts on the merged tree: `tmp/archguard-test-architecture/final-c.json` and `final-d.json` (`tmp/` is gitignored; not committed). Both sha256 `e52213c385449d519086fdd499350392e648fc97da4465da82601970554540d7`; `cmp` reports both the reports and the `--json` stdout **byte-identical**. (The pre-merge pair final-a/final-b, sha `d9f2a9b1…`, was identical too; final-c/d supersede it after the develop merge.)
- The report contains no timestamps and no absolute paths; scope globs are embedded under `scopes.*.globs`.
- The runner never writes into `.archguard/` (read-only manifest cross-check only); no `.archguard` temp artifact is committed.

### AC5 — anti-drift

- `git diff --name-only develop...HEAD` on the delivered branch: only `scripts/archguard-test-architecture.mjs` and `scripts/archguard-test-architecture.test.mjs` (the task file itself is in develop via the ABI write), all within Touches.
- `anti-drift-touches-check.js --task gap-test-architecture-measurement-scope --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-test-architecture-measurement-scope — 2 actual file(s), all within declared Touches (3 glob(s))` (run before and again after merging develop).
- No production threshold changed: the diff touches no ratchet baseline, `.archguard` config, or production source.

### AC6 — failure paths

- Syntax: the runner parses every unit/e2e file with the `typescript` compiler first (1160 files on the delivered tree, 0 diagnostics). Any diagnostic → exit 1 `syntax-parse-failed` with file/line/message written to `--out`.
- Scope mixing: guard negative arms (AC2) and CLI exit 1 `scope-isolation-violated` / `production-scope-contaminated`.
- ArchGuard parse failure: the optional tooling scope (141 `scripts/**/*.mjs`) fails closed on ArchGuard 0.1.45 — **130 files** rejected with `Cannot read properties of undefined (reading 'escapedName')`, first `scripts/__fixtures__/no-network-fetch.mjs`; the runner names every failing file in `tmp/archguard-test-architecture/tooling-failed.json` and exits 1. It was NOT skipped or reclassified. Follow-up: ArchGuard's JS/`.mjs` extraction needs a fix before the tooling scope can produce entities/relations; unit/e2e readings are unaffected.
- Missing package: exit 2 `archguard-unavailable` listing `--archguard-root`, `ARCHGUARD_PACKAGE_DIR`, and `node_modules/@yalehwang/archguard`.

### Static gates

- `node --test scripts/archguard-test-architecture.test.mjs` → **14 pass / 0 fail**.
- `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0.
- `oxlint scripts/archguard-test-architecture.mjs scripts/archguard-test-architecture.test.mjs` → exit 0.

## Architecture axis (ADR-007)

- L_G archguard test-architecture: unit_source_files=1052 e2e_source_files=108 unit_relations=7681 e2e_relations=571 production_manifest_source_files=1735 test_scope_cycles=0

The production `shared/src/server` graph is unchanged; the numeric L_G reading above is the new test-graph measurement this task produces.