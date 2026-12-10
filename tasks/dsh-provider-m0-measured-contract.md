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
Establish an auditable DSH integration contract from read-only investigation. Pin `@deepseek-ai/dsh@0.2.2-rc.5`, ACP transport, `compression:none`, per-user `DSH_HOME`, resident priority, and single-process multi-session as the agreed design. Separate measured, inferred, and not-evaluated claims. This task is contract investigation and fixtures only; it does not modify production provider code.

## Plan
1. Run the pinned CLI version and inspect `dsh --profile acp --dump-config` with a disposable DSH_HOME.
2. Exercise ACP initialize, session/new, session/list, session/resume, session/close, session/set_config_option, session/prompt, session/update, session/request_permission, and id-less session/cancel.
3. With an explicit profile patch, verify `compression:none` materializes vN.jsonl rather than vN.jsonl.zstd.
4. Verify two isolated DSH_HOME roots do not share sessions or credentials, and one ACP process serves two sessions.
5. Add sanitized fixtures, a deterministic fake and a contract test; document measured/inferred/not-evaluated evidence in docs/proposals/dsh-provider-integration.md.

## AC
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-contract.test.ts` exits 0 and asserts exact package version, ACP dump-config contract, two isolated DSH_HOME roots, one process serving two sessions, and the supported ACP method shapes.
- [x] The same test suite contains a named mutation red control: changing the compression patch away from `none` makes the expected `.jsonl` assertion fail.
- [x] `npm run typecheck` exits 0; CI contract tests use only the fake and sanitized fixtures and do not require real DSH credentials.
- [x] `docs/proposals/dsh-provider-integration.md` labels claims measured, inferred, or not-evaluated and does not claim external real-DSH evidence that has not been collected.

## DoD
A clean checkout can reproduce the measured ACP and storage contract with a fake and disposable roots. Fixtures contain no credentials, account identities, or host-specific paths. The proposal records commands, observed outputs, package version, isolation conditions, unsupported surfaces, and remaining uncertainty. No production provider code is changed in M0.

## ADR-007
该轴仍暗,理由:M0 只新增测试 fixture、fake 与 proposal 文档，未改任何生产模块结构。

## Touches
- `tasks/dsh-provider-m0-measured-contract.md`
- `docs/proposals/dsh-provider-integration.md`
- `server/modules/providers/tests/dsh-contract.test.ts (new)`
- `server/modules/providers/tests/fixtures/dsh-acp-session.jsonl (new)`
- `server/modules/providers/tests/fixtures/dsh-acp-config.json (new)`
- `server/modules/providers/tests/fixtures/fake-dsh.mjs (new)`
- `server/modules/providers/tests/helpers/fake-dsh-executable.ts (new)`