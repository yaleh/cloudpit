---
id: gap-shared-instance-ac540-develop-reds
title: "AC-540: fix the two develop-side reds blocking the final acceptance (MCP
  inventory + ASR shipping closure)"
status: ready
labels:
  - gap
  - shared-instance
  - security
  - mcp
  - typecheck
  - ac540
parent: null
children: []
extra:
  schema: execution
depends_on: []
goal_ac: AC-540
---
## Proposal

The AC-540 final-acceptance criterion (`node scripts/shared-instance/final-acceptance.mjs`) is red on a clean tree for two develop-side reasons that are independent of the WIP owner and outside the read-only Touches of `gap-ac540-final-acceptance-docs-wip-typecheck`:

1. **MCP inventory drift.** commit `0fe898358` registered the MCP tool `engineering_case_search`, but `docs/security/shared-instance-entry-inventory.json` has no row for it. The checker reports `unregistered MCP tool: engineering_case_search`; `entry-audit.test.mjs`, `permission-ratchet.test.mjs` and `security-audit.test.mjs` all red. The committed counts are stale (`mcpTools=38`, `total=117`).
2. **ASR fixture closure.** commit `083936c09` added `import ... from '@/shared/websocketCredential'` to `src/shared/api/requests.ts`, but `scripts/asr-proxy-only-ssrf-check.test.mjs`'s `SHIPPING_FILES` does not list `src/shared/websocketCredential.ts`. The copy-beside fixture cannot resolve the alias, so five ASR readings fail with `PROBE_THREW: Cannot find package '@/shared'`.

Fix both in one change. Add the inventory row and update every count/pin/doc that mirrors it; add the shipping file to the ASR fixture. No runtime code changes. This task unblocks AC-540 AC2/AC4; it does not edit the WIP from `screenshots.md 真实使用场景 [df7b92]`.

## AC

- [ ] AC1 MCP inventory parity: `docs/security/shared-instance-entry-inventory.json` contains the `mcp:engineering_case_search` row (`kind=mcp-tool`, `transport=mcp`, `surface=engineering_case_search`, `operationClass=read`, `readerDecision=allow`, `writerOwner=writer`, `file=server/modules/mcp-gateway/tools/read/mcp-engineering-case-search.ts`, `line=42`, anchor `ENGINEERING_CASE_SEARCH_TOOL_NAME = 'engineering_case_search'`); counts are `mcpTools=39`, `total=118`, `byCategory.mcp=40`; `node scripts/shared-instance/entry-audit.mjs --check` exits 0; `entry-audit.test.mjs`, `permission-ratchet.test.mjs` and `security-audit.test.mjs` exit 0.
- [ ] AC2 Mirrored pins/docs updated: `scripts/shared-instance/tests/security-audit.test.mjs` pins 118 entries / `mcp: 39` / `Inventory coverage: **118/118**`; `docs/security/shared-instance-entry-audit.md` counts and MCP table row updated (117→118, 38→39, `/mcp` rows and maintenance paragraph); `docs/security/shared-instance-audit.md` regenerated (or hand-updated) so its coverage counts and `### mcp (39)` section agree; `npm run docs:check` exits 0.
- [ ] AC3 ASR fixture closure: `scripts/asr-proxy-only-ssrf-check.test.mjs`'s `SHIPPING_FILES` includes `src/shared/websocketCredential.ts`; `node --test scripts/asr-proxy-only-ssrf-check.test.mjs` exits 0 with no `PROBE_THREW: Cannot find package '@/shared'`.
- [ ] AC4 No runtime code: `git diff --name-only` for the task contains only `tasks/`, `docs/security/`, and `scripts/` test files — no `server/` or `src/` runtime file; `npx tsc --noEmit -p scripts/tsconfig.json` exits 0.

## DoD

A clean tree at the then-current develop runs the four previously-red script tests green, the inventory and the two audit documents agree on 118 entries / 39 MCP tools, and AC-540's clean-tree `final-acceptance.mjs` can proceed past typecheck and suite. The WIP owner's files are untouched.

## Touches

- tasks/gap-shared-instance-ac540-develop-reds.md
- docs/security/shared-instance-entry-inventory.json
- docs/security/shared-instance-entry-audit.md
- docs/security/shared-instance-audit.md
- scripts/shared-instance/tests/security-audit.test.mjs
- scripts/asr-proxy-only-ssrf-check.test.mjs
