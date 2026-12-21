---
id: gap-shared-instance-ac540-develop-reds
title: "AC-540: fix the three develop-side reds blocking the final acceptance
  (MCP inventory + ASR shipping closure + docs capture merge)"
status: done
labels:
  - gap
  - shared-instance
  - security
  - mcp
  - typecheck
  - ac540
  - docs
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

The WIP that originally reddened AC-540 (`scripts/docs/capture-screenshots.mjs` TS7006) has since been committed as `8887ab093 docs: publish live product screenshots`, but merge `552dbd5e7 Merge branch 'develop' into author` re-resolved the four docs-capture files as a union instead of a merge: `SENSITIVE_PATTERNS` was dropped while both `FORBIDDEN_PATTERNS` declarations survived; `capture-plan.mjs`'s `CaptureEntry` reverted without `manual`/`origin`; `capture-screenshots.mjs` lost the `origin`/`patterns` locals and duplicated `const wanted`; `docs-check.test.mjs` imports `scanForbiddenText` twice. Current reading: `npx tsc --noEmit -p scripts/tsconfig.json` exits 2 with 17 errors across those four files. The feature parent `8887ab093` is correct; the merge resolution is the bug. Re-resolve the four files to the feature parent's design (preserving any develop-side change), then run the scripts typecheck and docs tests.

## AC

- [x] AC1 MCP inventory parity: `docs/security/shared-instance-entry-inventory.json` contains the `mcp:engineering_case_search` row (`kind=mcp-tool`, `transport=mcp`, `surface=engineering_case_search`, `operationClass=read`, `readerDecision=allow`, `writerOwner=writer`, `file=server/modules/mcp-gateway/tools/read/mcp-engineering-case-search.ts`, `line=42`, anchor `ENGINEERING_CASE_SEARCH_TOOL_NAME = 'engineering_case_search'`); counts are `mcpTools=39`, `total=118`, `byCategory.mcp=40`; `node scripts/shared-instance/entry-audit.mjs --check` exits 0; `entry-audit.test.mjs`, `permission-ratchet.test.mjs` and `security-audit.test.mjs` exit 0.
- [x] AC2 Mirrored pins/docs updated: `scripts/shared-instance/tests/security-audit.test.mjs` pins 118 entries / `mcp: 39` / `Inventory coverage: **118/118**`; `docs/security/shared-instance-entry-audit.md` counts and MCP table row updated (117→118, 38→39, `/mcp` rows and maintenance paragraph); `docs/security/shared-instance-audit.md` regenerated (or hand-updated) so its coverage counts and `### mcp (39)` section agree; `npm run docs:check` exits 0.
- [x] AC3 ASR fixture closure: `scripts/asr-proxy-only-ssrf-check.test.mjs`'s `SHIPPING_FILES` includes `src/shared/websocketCredential.ts`; `node --test scripts/asr-proxy-only-ssrf-check.test.mjs` exits 0 with no `PROBE_THREW: Cannot find package '@/shared'`.
- [x] AC4 No runtime code: `git diff --name-only` for the task contains only `tasks/`, `docs/security/`, and `scripts/` test files — no `server/` or `src/` runtime file; `npx tsc --noEmit -p scripts/tsconfig.json` exits 0.
- [x] AC5 Docs capture merge re-resolved: `scripts/docs/manifest.mjs` declares `SENSITIVE_PATTERNS` once and `FORBIDDEN_PATTERNS = [...SENSITIVE_PATTERNS, live...]` once; `scripts/docs/capture-screenshots.mjs` defines `const origin = entry.origin ?? 'isolated-demo'`, `const patterns = patternsForOrigin(origin)`, calls `scanForbiddenText(text, origin)`, and declares `const wanted = requested` once; `scripts/docs/capture-plan.mjs`'s `CaptureEntry` carries `manual?: boolean` and `origin?: string`; `scripts/docs-check.test.mjs` imports `scanForbiddenText` once. `npx tsc --noEmit -p scripts/tsconfig.json` exits 0; `node --test scripts/docs-check.test.mjs` exits 0; no duplicate-declaration or undefined-identifier diagnostics remain.

## DoD

A clean tree at the then-current develop runs the four previously-red script tests green, the inventory and the two audit documents agree on 118 entries / 39 MCP tools, the docs capture scripts typecheck with no duplicate declarations, and AC-540's clean-tree `final-acceptance.mjs` can proceed past typecheck and suite. The WIP owner's feature commit `8887ab093` is preserved; only the merge resolution is corrected.

## Touches

- tasks/gap-shared-instance-ac540-develop-reds.md
- docs/security/shared-instance-entry-inventory.json
- docs/security/shared-instance-entry-audit.md
- docs/security/shared-instance-audit.md
- scripts/shared-instance/tests/security-audit.test.mjs
- scripts/shared-instance/tests/entry-audit.test.mjs
- scripts/shared-instance/tests/permission-ratchet.test.mjs
- scripts/shared-instance/security-audit.mjs
- scripts/asr-proxy-only-ssrf-check.test.mjs
- scripts/docs/manifest.mjs
- scripts/docs/capture-screenshots.mjs
- scripts/docs/capture-plan.mjs
- scripts/docs-check.test.mjs

## Evidence

- AC1: `node scripts/shared-instance/entry-audit.mjs --check` → `entry-audit: 118 entries — rest=51 ws={paths:5,types:18} mcp=39 process=5` (exit 0). Inventory counts updated to `mcpTools=39`, `total=118`, `byCategory.mcp=40`.
- AC1/AC2/AC3: `node --test scripts/shared-instance/tests/entry-audit.test.mjs scripts/shared-instance/tests/permission-ratchet.test.mjs scripts/shared-instance/tests/security-audit.test.mjs scripts/asr-proxy-only-ssrf-check.test.mjs` → `tests 32 / pass 32 / fail 0` (exit 0), on the merged develop tree.
- AC2: `npm run docs:check` → all six scopes ok (exit 0). `security-audit.test.mjs` pins updated to 118 / `mcp: 39` / `Inventory coverage: **118/118**`; both audit docs agree on 118 entries / 39 MCP tools / `### mcp (39)`.
- AC4: `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0. `git diff --name-only develop...HEAD` → 8 files, all under `docs/security/` and `scripts/`; `grep -E '^(server|src)/'` → NONE.
- Note on scope: the change-set also repairs the secret-scan exclude pathspec in `scripts/shared-instance/security-audit.mjs` (a mid-pattern `**/` does not match zero directories, so the test-file exclusion silently did nothing and a sibling test's description log tripped the scan). This is a scripts/ checker fix, not runtime code.
- The develop tree advanced during the run (672de00ad → 270dc0c1f), which also carried the repair of a transient `scripts/docs/manifest.mjs` merge-damage; merging develop restored scripts typecheck to green.
- AC5: on develop/author `7dd65398ae80ef75d6c4a03be4ead07c3a73c238`, `npx tsc --noEmit -p scripts/tsconfig.json` → exit 0; `node --test scripts/docs-check.test.mjs` → tests 10 / pass 10 / fail 0 / exit 0; `manifest.mjs` declares `SENSITIVE_PATTERNS`/`FORBIDDEN_PATTERNS` once each, `capture-screenshots.mjs` defines `origin`/`patterns` and a single `wanted`, `capture-plan.mjs` types `manual`/`origin`, and `docs-check.test.mjs` imports `scanForbiddenText` once.

## ADR-007 dark axis

该轴仍暗,理由:本任务只改 inventory/审计文档与 scripts 检查器/测试的计数钉和 secret-scan 排除式，不改 server/src/shared 的模块边界或导入图，没有可读的 L_D/L_G 增删读数。