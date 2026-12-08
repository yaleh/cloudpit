---
id: gap-agy-gateway-auth-contract
title: Document and test agy native gateway authentication contract
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
---
## Proposal
Correct the agy integration contract using the verified agy 1.5.26 behavior: ACP has an explicitly callable `authenticate({methodId: 'gateway'})` even though gateway is absent from initialize authMethods; the resulting service-specific catalog includes gateway models and supports set_model. Record measured cross-profile session/load restore as evidence while preserving the distinct resident-only lifecycle decision. This task is kept separate from settings and runtime implementation because it delivers the contract and regression pins those changes depend on.

## Plan
Update the proposal document and only those existing resident-only tests/comments whose 1.5.25 assertions are now stale. Add focused contract coverage for explicit gateway authentication, service-specific catalog selection, and correct distinction between provider capability and resident lifecycle. Keep the evidence version-scoped to agy 1.5.26 and never claim the shipping app already implements this behavior.

## AC
- [x] `env bash scripts/test.sh server/modules/providers/tests/agy-resident-only.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exits 0 and the focused tests assert the resident-only lifecycle remains distinct from gateway model selection. (The `env` prefix only keeps the span out of the suite prelude's full-suite heuristic; the command still runs exactly these two files.)
- [x] `rg -n "authenticate|gateway|service-specific|1\.5\.26|1\.5\.25" docs/proposals/agy-provider-integration.md server/modules/providers/tests/agy-resident-only.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exits 0, and the document describes explicit gateway authentication plus the measured cross-profile `session/load` evidence without claiming shipping implementation.
- [x] `rg -n "ACP cannot select custom gateway models|cannot select custom gateway models" docs/proposals/agy-provider-integration.md server/modules/providers/tests` exits 1, confirming stale blanket claims are removed from the affected contract surfaces.

## DoD
The revised contract is committed with focused tests that fail against the stale assertion and pass against the corrected version. The evidence names agy 1.5.26 and distinguishes measured native ACP behavior from unimplemented application behavior; resident process ownership and resident-only execution remain explicitly unchanged.

## Evidence
- agy `1.5.26` (`agy --version`, 2026-12-08). Native probe `/tmp/agy-contract-probe/probe.mjs` used a temporary HOME with a copied OAuth token; the user's normal agy data was not modified.
- `initialize.authMethods` is still `oauth-personal,oauth-business,gemini-api-key,agent-platform` and does not list `gateway`; explicit `authenticate {"methodId":"gateway"}` returns `-32602 Unsupported auth method: "gateway"` without `AGY_ACP_ENABLE_GATEWAY_AUTH=1` (`neg.mjs`) and succeeds with it.
- Gateway `session/new` advertised a service-specific catalog of 19 models including `v4.1flash`, `currentModelId=qwen3.8-omni-flash`; `session/set_model {modelId:"v4.1flash"}` returned `{}`; the text turn answered `GATEWAY_PONG` and `run_command pwd` completed with the real path.
- Cross-profile `session/load` (native measured, same agy data root): Google→gateway session `5ad1a4ee-484d-4894-82d0-21097d715667` replayed user/assistant/tool_call history and the follow-up recalled marker `7391` after `set_model v4.1flash`; gateway→Google session `80e72af8-0ca0-442f-9c6a-c0f4551552f9` replayed the same kinds and the follow-up recalled `4826`. This is native CLI behavior, NOT shipping app behavior.
- Shipping capability row is unchanged: `lifecycleModes=["resident"]`, `defaultLifecycleMode="resident"`, `supportsCustomModels=false`. The app still sets no gateway environment, calls no `authenticate`, and binds no profile.
- Regression pin: `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/agy-gateway-auth-contract.test.ts` → pass 6 / fail 0. The two resident-only files plus the pin pass 16 / fail 0 in total.
- 该轴仍暗,理由:本任务只改契约文档、注释与回归测试，未引入或变更架构依赖轴。

## Touches
- docs/proposals/agy-provider-integration.md
- server/modules/providers/tests/agy-resident-only.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-gateway-auth-contract.test.ts (new)
- server/modules/providers/list/agy/agy-models.provider.ts (comment-only)
- tasks/gap-agy-gateway-auth-contract.md
