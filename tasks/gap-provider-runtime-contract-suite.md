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
- [x] AC2 **重复行为收敛**：列出已核对的四族测试、每组迁移前重复断言与迁移后的唯一 contract leg；重跑三家 fixture 与故意违约负例，核对每条被删断言有对应覆盖。以同一文件范围记录前后 LOC、重复行与时长，保留各家独有协议断言。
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

## Evidence (2026-12-13, AC2 round 2, after merging develop)

### (a) Contract suite and the three fixtures

- `server/modules/providers/tests/helpers/providerRuntimeContract.ts` (new, 730 lines): `ProviderRuntimeContractFixture` (sandbox/adapter factory, fake ACP transport, version guard, capability+facet matrix, expected frames) plus one `assess*` leg per contracted behaviour and `evaluateProviderRuntimeContract` for the negative control. Legs: `identity`, `read-facets`, `version-guard`, `sandbox-isolation`, `acp-handshake`, `prompt-turn`, `permission-decision`.
- `server/modules/providers/tests/provider-runtime-contract.test.ts` (new, 263 lines): registers `[agyFixture, codebuddyFixture, dshFixture]`. Each leg is ONE `test()` that loops all three fixtures. The host-process verb contract (`startHost`/`bind`/`submit`/`interrupt`/`reconfigure`/`unbind`/`closeHost`, lease/exit) is already asserted once across three adapters by the depends_on artifact `provider-host-lifecycle-contract.test.ts`; this suite owns the CLI/ACP/session-read envelope.
- Measured: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime-contract.test.ts` → tests 10 / pass 10 / fail 0 / skipped 0 (3.5 s).

### (b) Before/after over the same file scope

- 10 declared test files: **9,857 → 9,618 lines (−239)**.
- Five modified per-provider files: **5,404 → 5,165 (−239)** — agy-contract 1242→1103, codebuddy-contract 1103→1085, dsh-contract 1089→1070, agy-read-facets 842→815, dsh-read-facets 1128→1092. The other five Touches files are unchanged.
- Duplicate lines: the implementation commit deleted **271** duplicate assertion lines and added **21** replacement comment lines (net −250). After the coverage restorations below the same scope reads −239.
- Duration, same five-file scope: before **92 tests / 8.8 s** → after **86 tests / 8.6 s**. The new shared suite adds **10 tests / 3.5 s** (7 legs × 3 fixtures, negative control, LOC ratchet, loop guard).
- Provider test corpus: **98,492 lines / 194 `.ts` files / 188 `*.test.ts`** (excluding the ratchet file itself). The only-down ratchet is pinned at 98,492; it rose from 98,443 by develop's net +2 lines and +47 lines of restored shared coverage.
- The old 65,000 target is NOT met and stays on record. Per DoD, AC2 is judged by the behaviour mapping: the remaining ~33k is distinct measured protocol coverage, not duplicated envelope assertions.

### (c) Four families checked + deleted duplicate → contract leg mapping

| Family | Files checked | Duplicate assertions found | Now owned by |
| --- | --- | --- | --- |
| `*-contract` | agy / codebuddy / dsh contract | agy: 4 tests; codebuddy: version-guard test; dsh: version-guard half of the package-pin test | version-guard, sandbox-isolation, acp-handshake, prompt-turn, permission-decision |
| `*-read-facets` | agy / dsh | agy: registry identity test; dsh: registry identity test | identity + read-facets |
| `*-resident-*` | agy-resident-acp, codebuddy-resident-features, dsh-resident-acp | none: each pins provider-specific resident facts (timeout defaults, addressable replay, inputWhileBusy, leases, multiplexed same-user sessions) | kept in place |
| `*-permission-bridge` | codebuddy-permission-bridge, dsh-permission-bridge (agy-permission-bridge also exists) | none: the shared leg owns only the common allow/reject envelope; these files pin measured option families, card policy, whitelists, timeouts, digests | permission-decision + kept provider tests |

| Deleted test | File | Contract leg | Provider-specific assertions kept |
| --- | --- | --- | --- |
| `fake agy runs under a temp PATH without a real agy or ~/.gemini` | agy-contract | sandbox-isolation | nothing lost — `~/.gemini` absence restored in the shared leg via `forbiddenHomeEntry` |
| `the version guard is readable and rejects a different CLI version` | agy-contract | version-guard | agentInfo.version / acpRecord version pins remain in agy-contract |
| `fake ACP transport serves initialize, session/new, session/prompt and permission` | agy-contract | acp-handshake + prompt-turn + permission-decision (allow arm) | `name: run_command` / `kind: execute` remain in agy-permission-bridge + agy-cross-profile-restore-evidence |
| `a denied permission is reported as a failed tool, not a silent success` | agy-contract | permission-decision (deny arm) | `/Permission denied/` and `DENIED` text remain in agy-permission-bridge |
| `the version guard is readable and rejects 2.189.9 and an empty version` | codebuddy-contract | version-guard | empty-version refusal restored in the shared leg; exact message wording dropped (wording, not behaviour) |
| `package pin and version guard agree with the sanitized fixture` (version half) | dsh-contract | version-guard | the package-pin half stays as its own test |
| `the registry mounts agy with every read facet and the resident host driver` | agy-read-facets | identity + read-facets | exact `lifecycleModes: ['resident']` remains in agy-resident-only / agy-capability-and-login |
| `the registry mounts dsh with every read facet and no host driver` | dsh-read-facets | identity + read-facets (incl. `absentFacets: ['fork','rename']`) | field-by-field capability row remains in dsh-frontend; resident-only runtime refusal restored as its own test |

Coverage found missing during this round's per-assertion audit and restored:
1. the throwaway home must not carry `~/.gemini` / `~/.dsh` — `forbiddenHomeEntry` on the shared sandbox-isolation leg;
2. an empty CLI version must be refused — a second arm of the shared version-guard leg;
3. dsh's per-run runtime must refuse with `DSH_RESIDENT_ONLY` and `abort()` must be a no-op — restored as `dsh is resident-only: the per-run runtime refuses and abort is a no-op` in dsh-read-facets.

### (d) Negative control

`negative control: dropping the version guard is reported as a version-guard violation` → a fixture whose `assertMeasuredVersion` accepts anything yields exactly **two** version-guard violations (`a drifted version "0.0.0-contract-drift" was accepted`, `an empty version was accepted`); the real agy fixture on the same leg yields `[]`. The evaluator is the red/green surface, so the control proves both refusal arms are load-bearing rather than vacuous. All three fixtures were re-run through every leg: 10/10 green.

### (e) Gates (this round)

- Provider corpus (`--test-concurrency=12`, all `server/modules/providers/tests/**/*.test.ts`): tests **1308 / pass 1301 / fail 0 / skipped 7** (167.5 s) — fully green, including the previously flaky `claude-resident-peer-name-refresh`.
- Five-file same-scope run: **86 / pass 86 / fail 0** (8.6 s).
- Contract suite: **10 / pass 10 / fail 0** (3.5 s).
- `npm run typecheck` → exit 0 (client + server + scripts).
- `architecture-ratchet.test.ts` + `server-import-cycle-budget.test.ts` → tests 25 / pass 25 / fail 0.
- `npm run lint` → exit 0 (only pre-existing import-order warnings in develop files).
- `scripts/suite-duration-baseline.tsv` already carries the 3600 ms row for the new suite; no new file this round, so no further row change.

### (f) Anti-drift

`node --no-warnings anti-drift-touches-check.js --task gap-provider-runtime-contract-suite --worktree <wt> --merge-target develop` → `ANTI-DRIFT OK: task gap-provider-runtime-contract-suite — 8 actual file(s), all within declared Touches (17 glob(s))` (exit 0).

### (g) ADR-007 dark axis

该轴仍暗,理由:本任务只改 provider 测试与时长基线，未运行全仓 archguard L_D/L_G 读数；架构棘轮与 server-import-cycle-budget 门已绿。

### Remaining duplicate groups / unique behaviour

- Remaining groups: none of the deleted families has a second per-provider copy of the same envelope assertion; each contracted behaviour now has one leg. The per-provider files still carry measured protocol coverage that has no shared equivalent (headless event order, exact reject families, transcript schemas, model catalogs, permission-policy cards) and is intentionally kept.
- Unique behaviour kept per provider: agy (resident-only ACP, commands, gateway auth), codebuddy (agent-teams env gate, replay/addressable, agent messages), dsh (multiplexed leases, per-user DSH_HOME, compression:none journals, approval broker).
