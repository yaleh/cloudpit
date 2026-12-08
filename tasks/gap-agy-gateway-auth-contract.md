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
- [ ] `bash scripts/test.sh server/modules/providers/tests/agy-resident-only.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exits 0 and the focused tests assert the resident-only lifecycle remains distinct from gateway model selection.
- [ ] `rg -n "authenticate|gateway|service-specific|1\.5\.26|1\.5\.25" docs/proposals/agy-provider-integration.md server/modules/providers/tests/agy-resident-only.test.ts server/modules/providers/tests/agy-resident-acp.test.ts` exits 0, and the document describes explicit gateway authentication plus the measured cross-profile `session/load` evidence without claiming shipping implementation.
- [ ] `rg -n "ACP cannot select custom gateway models|cannot select custom gateway models" docs/proposals/agy-provider-integration.md server/modules/providers/tests` exits 1, confirming stale blanket claims are removed from the affected contract surfaces.

## DoD
The revised contract is committed with focused tests that fail against the stale assertion and pass against the corrected version. The evidence names agy 1.5.26 and distinguishes measured native ACP behavior from unimplemented application behavior; resident process ownership and resident-only execution remain explicitly unchanged.

## Touches
- docs/proposals/agy-provider-integration.md
- server/modules/providers/tests/agy-resident-only.test.ts
- server/modules/providers/tests/agy-resident-acp.test.ts
- server/modules/providers/tests/agy-gateway-auth-contract.test.ts (new)
- tasks/gap-agy-gateway-auth-contract.md