---
id: dsh-provider-m0-measured-contract
title: DSH provider M0：把 ACP、compression:none、per-user DSH_HOME
  与多路复用实测固化成契约、fixture 与 fake dsh
status: ready
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-493
---
## Proposal
Establish an auditable DSH integration contract from read-only investigation, keeping observed facts separate from inference and unsupported areas. Pin the package to `@deepseek-ai/dsh@0.2.2-rc.5`, ACP transport, `compression:none`, per-user `DSH_HOME`, resident priority, and one ACP process multiplexing multiple sessions; do not claim external real-DSH evidence is available.

## Plan
Inspect the exact package version and ACP `dump config` without modifying user data. Use disposable isolated DSH_HOME roots to verify the compression patch emits vN.jsonl and exercise one ACP process serving two sessions. Capture sanitized, secret-free fixtures and a deterministic fake dsh; write measured/inferred/not-evaluated findings to the proposal document, then add contract tests including a mutation red control.

## AC
- [ ] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-contract.test.ts` exits 0 and asserts exact package version, ACP dump-config contract, two isolated DSH_HOME roots, one process serving two sessions, and all supported methods: permission request, cancel notification, config options, resume, list, and close.
- [ ] The same test suite's named mutation red-control test changes the compression patch from `none`; it observes the expected `.jsonl` contract failure and exits nonzero for the mutated behavior.
- [ ] `npm run typecheck` exits 0; the tests use only the fake and sanitized fixtures and do not require real dsh in CI.
- [ ] `docs/proposals/dsh-provider-integration.md` labels every statement as measured, inferred, or not-evaluated, and does not claim external real-DSH evidence is available.

## DoD
The delivered fixture and fake reproduce the measured ACP contract from a clean checkout, contain no credentials or secret-bearing user data, and drive assertions against actual adapter behavior rather than fixture presence alone. The proposal records commands, outputs, environment boundaries, limitations, and evidence provenance; real external DSH behavior remains explicitly not-evaluated unless independently measured.

## Touches
- `tasks/dsh-provider-m0-measured-contract.md`
- `docs/proposals/dsh-provider-integration.md`
- `server/modules/providers/tests/dsh-contract.test.ts`
- `server/modules/providers/tests/fixtures/fake-dsh.mjs (new)`
- `server/modules/providers/tests/fixtures/dsh-acp-session.jsonl (new)`
- `server/modules/providers/tests/fixtures/dsh-acp-config.json (new)`
- `server/modules/providers/tests/fixtures/dsh-contract-helpers.ts (new)`