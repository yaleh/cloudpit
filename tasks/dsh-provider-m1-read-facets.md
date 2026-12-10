---
id: dsh-provider-m1-read-facets
title: DSH provider M1：注册 provider 与只读面（auth、models、MCP、skills、sessions、synchronizer）
status: todo
labels:
  - feature
parent: null
children: []
extra:
  schema: execution
depends_on:
  - dsh-provider-m0-measured-contract
goal_ac: AC-494
---
## Proposal
Register DSH as a provider and implement only the read-only facets explicitly supported by the M0 contract. Pin `@deepseek-ai/dsh@0.2.2-rc.5`, ACP transport, per-user DSH_HOME and credentials isolation, `compression:none`, resident priority, and a single multiplexed ACP process as the agreed integration decisions. Do not introduce a resident runtime or per-run spawning in this task.

## Plan
Add DSH to the provider union, registry, interfaces, and capability declarations. Implement isolated auth/config reads, static model fallback plus a live configOptions cache without any custom-model write path, user-scope stdio/http MCP reads, `~/.agents/skills` SKILL.md discovery, compression:none vN.jsonl history reads, and synchronizer wiring. Fail closed for unavailable settings and explicitly report zstd as unsupported.

## AC
- [ ] `node --test server/modules/providers/tests/dsh-read-facets.test.ts` exits 0 and verifies provider registration, per-user DSH_HOME and credential isolation, static model fallback, live configOptions cache refresh, and that no custom-model write is exposed.
- [ ] The same test command verifies only user-scope stdio/http MCP entries and `~/.agents/skills/*/SKILL.md` are read, and zstd input produces an explicit unsupported result rather than guessed content.
- [ ] The test asserts the vN.jsonl reader uses `compression:none`, and unavailable or malformed user configuration fails closed without starting a DSH process.
- [ ] `npm run typecheck` exits 0; `node --test server/modules/providers/tests/provider-capability-pins.test.ts` exits 0 and covers the added closed-set row and cross-module registry pins.

## DoD
Read facets operate against isolated temporary DSH_HOME roots and sanitized fixtures, with no secret values in snapshots or logs. Provider registration is exercised through the same interface used by the application; tests demonstrate no runtime launch, no user-scope widening, no custom-model write path, and an explicit unsupported zstd outcome.

## Touches
- `tasks/dsh-provider-m1-read-facets.md`
- `server/modules/providers/provider-message.ts`
- `server/modules/providers/interfaces.ts`
- `server/modules/providers/registry.ts`
- `server/modules/providers/capabilities.ts`
- `server/modules/providers/services/provider-capabilities.ts`
- `server/modules/providers/list/dsh/config.ts (new)`
- `server/modules/providers/list/dsh/auth.ts (new)`
- `server/modules/providers/list/dsh/models.ts (new)`
- `server/modules/providers/list/dsh/mcp.ts (new)`
- `server/modules/providers/list/dsh/skills.ts (new)`
- `server/modules/providers/list/dsh/sessions.ts (new)`
- `server/modules/providers/list/dsh/synchronizer.ts (new)`
- `server/modules/providers/tests/dsh-read-facets.test.ts (new)`
- `server/modules/providers/tests/fixtures/dsh-read-facets/ (new)`
- `server/modules/providers/tests/provider-capability-pins.test.ts`
- `server/modules/providers/tests/fixtures/provider-capability-pins.json`