---
id: dsh-provider-m1-read-facets
title: DSH provider M1：注册 provider 与只读面（auth、models、MCP、skills、sessions、synchronizer）
status: ready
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
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-read-facets.test.ts` exits 0 and verifies provider registration, per-user DSH_HOME and credential isolation, static model fallback, live configOptions cache refresh, and that no custom-model write is exposed.
- [x] `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/dsh-read-facets.test.ts` verifies only user-scope stdio/http MCP entries and `~/.agents/skills/*/SKILL.md` are read, and zstd input produces an explicit unsupported result rather than guessed content.
- [x] The same test asserts the vN.jsonl reader uses `compression:none`, and unavailable or malformed user configuration fails closed without starting a DSH process.
- [x] `npm run typecheck` exits 0; the test covers the provider capability declarations and registration contract.

## DoD
Read facets operate against isolated temporary DSH_HOME roots and sanitized fixtures, with no secret values in snapshots or logs. Provider registration is exercised through the same interface used by the application; tests demonstrate no runtime launch, no user-scope widening, no custom-model write path, and an explicit unsupported zstd outcome.

## ADR-007
该轴仍暗,理由:M1 只注册 dsh 的只读 provider 面（DSH_HOME 配置、auth、models 缓存、MCP 声明、skills、compression:none 会话读取），不引入 resident runtime；除按 AC-394 (c) 登记的 modules/providers/list/dsh 外没有新的 L_D/L_G 读数。

## Touches
- `tasks/dsh-provider-m1-read-facets.md`
- `server/shared/types/provider-message.ts`
- `server/shared/types/interfaces.ts`
- `server/modules/providers/provider.registry.ts`
- `server/modules/providers/services/provider-capabilities.service.ts`
- `server/modules/providers/services/provider-model-merge.ts`
- `server/modules/providers/services/session-synchronizer.service.ts`
- `server/modules/providers/list/dsh/provider.ts (new)`
- `server/modules/providers/list/dsh/config.ts (new)`
- `server/modules/providers/list/dsh/auth.ts (new)`
- `server/modules/providers/list/dsh/models.ts (new)`
- `server/modules/providers/list/dsh/mcp.ts (new)`
- `server/modules/providers/list/dsh/skills.ts (new)`
- `server/modules/providers/list/dsh/sessions.ts (new)`
- `server/modules/providers/tests/dsh-read-facets.test.ts (new)`
- `server/modules/providers/tests/mcp.test.ts`
- `server/modules/providers/tests/provider-runtime.service.test.ts`
- `server/modules/providers/tests/provider-shell-facet.test.ts`
- `server/modules/debug-agent/tests/debug-agent-frames.test.ts`
- `server/modules/debug-agent/tests/debug-agent-host-driver.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.test.ts`
- `server/shared/tests/cloudpit-goal-exit-gate.baseline.json`
- `server/shared/tests/server-import-cycle-budget.test.ts`
- `server/shared/tests/server-import-cycle-budget.baseline.json`

## Blocker

**2026-12-10T10:09:52.260Z — worker 未落地（exited-not-landed）**

- 未落地原因：step=suite: __PERFILE__ duration_ms=125410 server/modules/providers/tests/model-gateway-end-to-end.test.ts passed=false end_ms=1796896438699
- run_id：wk-prod-anchor
- session_id：c81d848d-0c7b-48ce-a992-ea84cfeee562
