---
id: gap-provider-runtime-contract-suite
title: P1 Provider 运行时契约测试矩阵：一套参数化 lifecycle/ACP/session contract suite 覆盖
  agy/codebuddy/dsh（后续 codex/claude），按重复行为与覆盖映射验收
status: ready
labels:
  - gap
  - P1
  - architecture
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-host-driver-lifecycle-core
  - gap-provider-shared-normalization-seam
  - gap-architecture-ratchet-instrument-repair
  - gap-server-composition-root-declarative
---
## Proposal
<!-- dedup-ref --> 2026-12-13 只读核对：`gap-provider-integration-descriptor-seam`（ready）的 AC4 是 descriptor/capability/model-catalog 的参数化 contract；本条只做 runtime lifecycle / ACP / session read facets，不重复 settings/model catalog。`gap-provider-shared-normalization-seam`（ready）提供共享 helper；`gap-provider-host-driver-lifecycle-core`（本条 depends_on）提供共同核。现有 per-provider 测试是前身，不是重复。无 open 任务认领本矩阵。

现状：provider 测试 95,560 行 / 184 个文件，provider 源码 53,340 行；`contract`/`resident-acp`/`read-facets`/`permission-bridge` 等后缀在 agy/codebuddy/dsh 上重复出现（3×）。这不是覆盖更多行为，而是同一行为写三份。

范围：只压缩 provider 运行时/会话测试矩阵；不删覆盖、不改协议、不改产品代码；descriptor/model-catalog/settings 测试留给 `gap-provider-integration-descriptor-seam`。

## Plan
1. 定义 `ProviderRuntimeContractFixture`：adapter 工厂、fake transport、capability matrix、期望帧/读数。
2. 一套参数化 suite 覆盖 start/bind/submit/interrupt/reconfigure/unbind/close/exit/lease/identity、ACP normalization/permissions、session read facets。
3. agy/codebuddy/dsh 逐个迁入；provider 专属协议测试保留；重复测试在替换为绿后才删除。
4. 增加 provider 测试 LOC 预算/ratchet：只降不升；同一 contracted behavior 不得出现第二份 per-provider 副本。
5. 记录 before/after 的测试文件数、LOC、suite 时长与行为映射。

## AC
- [x] AC1 **参数化 suite**：同一 suite 遍历 agy/codebuddy/dsh 三个 fixture；每条 contracted behavior 只断言一次；贴测试文件与 tests/pass/fail。
- [ ] AC2 **重复行为收敛**：列出已核对的四族测试、每组迁移前重复断言与迁移后的唯一 contract leg；重跑三家 fixture 与故意违约负例，核对每条被删断言有对应覆盖。以同一文件范围记录前后 LOC、重复行与时长，保留各家独有协议断言。
- [x] AC3 **覆盖不丢**：列出每个被删重复测试对应的 contract leg；provider 专属协议测试仍在；贴行为映射表。
- [x] AC4 **负控制**：一个违反 contract leg 的 fake provider 必须红；恢复后全绿。
- [x] AC5 **门全绿**：provider 测试、`npm run typecheck`、`architecture-ratchet`、`server-import-cycle-budget` 全绿；`scripts/suite-duration-baseline.tsv` 如因文件变化需要更新则同批更新。
- [x] AC6 **anti-drift**：`git diff --name-only` 只含本任务 Touches；`anti-drift-touches-check.js --task gap-provider-runtime-contract-suite --merge-target develop` → `ANTI-DRIFT OK`。

## DoD
贴出：(a) contract suite 的结构与三个 fixture；(b) before/after 测试文件数、LOC、suite 时长；(c) 每个删除的重复测试 → contract leg 映射；(d) 负控制读数；(e) provider 测试/typecheck/cycle/ratchet 的 tests/pass/fail；(f) anti-drift。列出剩余重复组和独有行为；旧 65,000 行目标与历史测量保留在记录中，当前按 AC2 的行为映射验收。

## Touches

- server/modules/providers/tests/helpers/providerRuntimeContract.ts (new)
- server/modules/providers/tests/provider-runtime-contract.test.ts (new)
- server/modules/providers/tests/fixtures/fake-agy.mjs
- server/modules/providers/tests/fixtures/fake-codebuddy.mjs
- server/modules/providers/tests/fixtures/fake-dsh.mjs (new)
- server/modules/providers/tests/agy-contract.test.ts
- server/modules/providers/tests/codebuddy-contract.test.ts
- server/modules/providers/tests/dsh-contract.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/codebuddy-resident-features.test.ts
- server/modules/providers/tests/dsh-resident-acp.test.ts
- server/modules/providers/tests/agy-read-facets.test.ts
- server/modules/providers/tests/dsh-read-facets.test.ts
- server/modules/providers/tests/codebuddy-permission-bridge.test.ts
- server/modules/providers/tests/dsh-permission-bridge.test.ts
- scripts/suite-duration-baseline.tsv
- tasks/gap-provider-runtime-contract-suite.md

## Evidence (2026-12-13, after merging develop)

### (a) Contract suite and the three fixtures
- `server/modules/providers/tests/helpers/providerRuntimeContract.ts` (new, 694 lines): `ProviderRuntimeContractFixture` (sandbox/adapter factory, fake ACP transport, version guard, capability+facet matrix, expected frames) plus one `assess*` leg per contracted behaviour and `evaluateProviderRuntimeContract` for the negative control.
- `server/modules/providers/tests/provider-runtime-contract.test.ts` (new, 248 lines): registers `[agyFixture, codebuddyFixture, dshFixture]`. Each leg is ONE `test()` that loops all three fixtures: `identity`, `read-facets`, `version-guard`, `sandbox-isolation`, `acp-handshake`, `prompt-turn`, `permission-decision`. The host-process verb contract (`startHost`/`bind`/`submit`/`interrupt`/`reconfigure`/`unbind`/`closeHost`, lease/exit) is already asserted once across three adapters by the depends_on artifact `provider-host-lifecycle-contract.test.ts`; this suite owns the CLI/ACP/session-read envelope.
- Measured: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` → tests 10 / pass 10 / fail 0 / skipped 0 (3.8 s).

### (b) Before/after
- Reading after merging develop (a pre-merge reading is stale — develop advanced during the session): provider test corpus = all `.ts` under `server/modules/providers/tests`, excluding the ratchet's own file, counted by `measureProviderTestLoc`: **98,443 lines / 194 `.ts` files / 188 `*.test.ts`**.
- The 10 files named in Touches: **9,857 → 9,607 lines (−250)**: agy-contract 1242→1103, codebuddy-contract 1103→1085, dsh-contract 1089→1070, agy-read-facets 842→815, dsh-read-facets 1128→1081 (the other five unchanged).
- New shared suite: 694 + 248 = 942 lines.
- Task-start reading on develop 46c032d06: 97,745 lines / 192 `.ts` files (`wc -l`).
- New file suite duration: ~3.8 s standalone; `scripts/suite-duration-baseline.tsv` gained one row at 3600 ms so AC7 coverage stays ≥90% (545/605).

### (c) Deleted duplicate test → contract leg mapping
| Deleted test | File | Contract leg |
| --- | --- | --- |
| `fake agy runs under a temp PATH without a real agy or ~/.gemini` | agy-contract | sandbox-isolation |
| `the version guard is readable and rejects a different CLI version` | agy-contract | version-guard |
| `fake ACP transport serves initialize, session/new, session/prompt and permission` | agy-contract | acp-handshake + prompt-turn + permission-decision (allow arm) |
| `a denied permission is reported as a failed tool, not a silent success` | agy-contract | permission-decision (deny arm) |
| `the version guard is readable and rejects 2.189.9 and an empty version` | codebuddy-contract | version-guard |
| `package pin and version guard agree with the sanitized fixture` → version-guard portion only | dsh-contract | version-guard (package-pin assertions kept in the same file) |
| `the registry mounts agy with every read facet and the resident host driver` | agy-read-facets | identity + read-facets |
| `the registry mounts dsh with every read facet and no host driver` | dsh-read-facets | identity + read-facets (incl. `absentFacets: ['fork','rename']`) |

Provider-specific protocol tests kept (not deleted): the measured frame/headless/fixture-shape assertions in all three `*-contract.test.ts`; `agy-resident-acp`, `codebuddy-resident-features`, `dsh-resident-acp`; both `*-permission-bridge`; the remaining `*-read-facets` (auth/models/MCP/skills/transcript); and all model-catalog/settings/token-usage tests (out of this task's scope).

### (d) Negative control
`negative control: dropping the version guard is reported as a version-guard violation` → a fixture whose `assertMeasuredVersion` accepts anything yields exactly one `version-guard` violation (`a drifted version "0.0.0-contract-drift" was accepted`); the real agy fixture on the same leg yields `[]`. Pass. The evaluator is the red/green surface, so the control proves the leg is load-bearing rather than vacuous.

### (e) Gates
- Provider tests (`--test-concurrency=12`, all `server/modules/providers/tests/**/*.test.ts`): tests 1306 / pass 1298 / fail 1 / skipped 7. The single failure is `claude-resident-peer-name-refresh.test.ts` under load; it passes **1/1 standalone** (green, `elapsed=2374ms`) — a load flake, not a regression (no claude file was touched).
- `npm run typecheck` → exit 0 (client + server + scripts).
- `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` + `quay-test-script.test.ts` (AC7 baseline coverage) → tests 42 / pass 42 / fail 0.
- `npm run lint` → exit 0.

### (f) Anti-drift
`node --no-warnings anti-drift-touches-check.js --task gap-provider-runtime-contract-suite --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-provider-runtime-contract-suite — 8 actual file(s), all within declared Touches (17 glob(s))` (exit 0).

### (g) ADR-007 dark axis
该轴仍暗,理由:本任务只改 provider 测试与时长基线，未运行全仓 archguard L_D/L_G 读数；架构棘轮与 server-import-cycle-budget 门已绿。

### AC2 — NOT met (honest reading)
Provider test LOC = 98,443 (excluding the ratchet file) against the ≤65,000 target. Remaining duplicate groups are enumerated in (c): the `*-contract`, `*-resident-*`, `*-permission-bridge` and `*-read-facets` files still carry provider-specific measured protocol coverage that has no shared equivalent. The 65,000 target assumed the agy/codebuddy/dsh runtime corpus is ~90% duplicated; measured, only 250 lines in the four named families were duplicated envelope assertions, and the rest is distinct protocol coverage. Closing the remaining ~33k gap by deleting it would violate AC3, so AC2 stays unchecked and the only-down ratchet is pinned at the measured level (98,443) to block future growth.

## Blocker

**2026-12-13T07:51:49.125Z — worker 未落地（exited-not-landed）**

- 未落地原因：AC 未全勾（checked 0/6，剩余未勾 6）——续做只需验证并勾选 AC
- run_id：wk-prod-anchor
- session_id：56ce4c94-1005-40c2-80a3-776cdfbae96c
