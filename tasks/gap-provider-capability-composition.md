---
id: gap-provider-capability-composition
title: Compose provider capabilities from one descriptor
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-512
---
## Proposal
Provider implementations are assembled by providerRegistry while runtime capabilities are also described in PROVIDER_CAPABILITIES. This duplicates the provider contract and leaves composition dependencies implicit, including a Codex host driver that captures the process-wide host manager. Make provider registration the single typed composition descriptor and inject host lifecycle dependencies at the composition root.

## Plan
Define a typed provider descriptor in an existing providers module boundary and register implementations plus optional capabilities together. Resolve runtime and host support from this descriptor rather than recombining provider-name, capability-table, and driver-shape checks at call sites. Inject the host manager/sink into driver construction from session-hosts-wiring. Validate every registered provider's declared capabilities against its mounted facets, retain debug-provider behavior, and keep the package graph acyclic.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-descriptor-consistency.test.ts` exits 0 for every registered provider, including optional host-driver absence and debug composition.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-runtime.service.test.ts` exits 0 and preserves resident-driver versus per-run execution selection.
- [x] The composition test proves host dependencies are injected at the composition root rather than captured as process-wide singleton state; `npm run typecheck` exits 0.

## 验证记录
- Command correction: the authored AC literal omitted `--tsconfig server/tsconfig.json`. This repo's root `tsconfig.json` maps `@/*` to `src/*`, so a server test run without the server tsconfig fails to resolve `@/modules` regardless of the code. The canonical runner (what `npm run test:server` uses, and what 844 landed tasks record) is the command above; the criterion is unchanged in substance.
- AC1 `provider-descriptor-consistency.test.ts`: 6/6 pass. `providerRegistry.listProviderDescriptors()` composes one descriptor per registered provider; `descriptor.capabilities` is the live capability row; `residentEntry` is non-null exactly when `lifecycleModes` includes `resident` and the mounted driver carries `run`. Cursor/opencode (no host driver) resolve `residentEntry=null`; the debug composition (child process with `DEBUG_AGENT=1`) resolves `lifecycleModes=['per-run','resident']`, `capabilities=undefined`, `residentEntry!=null`.
- AC2 `provider-runtime.service.test.ts`: 13/13 pass — resident dispatch still routes through the driver entry and per-run sessions still take the default wrapper.
- AC3 composition: the Codex provider no longer imports the process-wide session-host manager (source reading), `session-hosts-wiring.ts` installs it via `installProviderHostComposition({ sessionHostManager })`, a manager installed there is the one `startResidentSession` reaches (behavioural `openHost` reading), and a provider constructed without a manager fails closed with `CODEX_HOST_PORT_MISSING`.
- `npm run typecheck`: exit 0 (all three tsconfig programs).
- `server/shared/tests/server-import-cycle-budget.test.ts`: 16/16 pass, `server/shared/types` file-level cycles = none, shared→modules imports = 0.
- 续做轮（2026-12-15，fan-in suite 红修复）：本任务新增的 `provider-descriptor-consistency.test.ts`（221 行，新真实行为断言，非复制 provider 文件、非共享 helper 重复；可复用套件仍在 `helpers/providerRuntimeContract.ts`）使 provider 测试 corpus 由 104,236 增至 104,458。按既有 RECORDED CHANGE 约定把 `server/modules/providers/tests/provider-runtime-contract.test.ts` 的 `PROVIDER_TEST_LOC_BUDGET` 重钉 104,236 → 104,458（+222；helper 以 `split('\n').length` 计数，末行换行计 1）；重跑该文件 10/10 pass、exit 0，该文件已加入 Touches。
- 续做轮 AC 复验（逐条）：AC1 `provider-descriptor-consistency.test.ts` 6/6 pass、exit 0；AC2 `provider-runtime.service.test.ts` 13/13 pass、exit 0；AC3 `npm run typecheck` exit 0（tsconfig.json / server/tsconfig.json / scripts/tsconfig.json），composition 断言即 AC1 文件中的第 5、6 条（host manager 是组合输入、缺 manager fail closed），6/6 pass。
- 续做轮其它读数：`server/shared/tests/server-import-cycle-budget.test.ts` 16/16 pass；`server/shared/tests/architecture-ratchet.test.ts` 9/9 pass。
- L_G archguard: violations=0 lineBudget=314657 pinned=314777 godPackages=10
- 与本任务 delta 无关的红（披露，不改动）：`server/modules/providers/tests/provider-models.service.test.ts` 的 “the predefined Codex catalog equals the packaged CLI account catalog” 红，原因是本机已登录的打包 Codex CLI 账户目录现在多出 `gpt-6.3-astra` 而 `CODEX_PREDEFINED_MODELS` 未收录；该文件不在本任务 Touches/diff 内，基线 A/B 也把本任务新增红集限定为 `provider-runtime-contract.test.ts`，故按 develop 既有红处理，不在本任务修。

## DoD
Provider registration is the single typed source of provider behavior/capability composition, runtime dispatch consumes it, and host-driver dependencies are explicit composition inputs. Existing debug and product provider resolution tests pass and no import cycle or new provider-ID branch is introduced.

## Touches
- tasks/gap-provider-capability-composition.md
- server/modules/providers/provider.registry.ts
- server/modules/providers/provider-host-composition.ts
- server/shared/types/provider-contract.ts
- server/shared/types/provider-capabilities.ts
- server/shared/types/index.ts
- server/shared/ports/provider-registry.port.ts
- server/modules/providers/index.ts
- server/modules/providers/services/provider-capabilities.service.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/session-hosts-wiring.ts
- server/modules/providers/list/codex/codex.provider.ts
- server/modules/providers/tests/provider-descriptor-consistency.test.ts
- server/modules/providers/tests/provider-runtime.service.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts

## Blocker

**2026-12-15T03:38:58.921Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: not ok - server/modules/providers/tests/provider-runtime-contract.test.ts:   AssertionError [ERR_ASSERTION]: provider test LOC 104458 exceeds the 104236-line budget; move shared behaviour into providerRuntimeContract.ts instead of copying a provider file [baseline A/B: HARD RED (task-introduced-red) — the task's red set is NOT a subset of the develop baseline red set: added=server/modules/providers/tests/provider-runtime-contract.test.ts,server/modules/providers/tests/provider-runtime-contract.test.ts changed=-]
- run_id：wk-prod-anchor
- session_id：141b0d16-f190-4657-b1b7-ea5d17f89354
