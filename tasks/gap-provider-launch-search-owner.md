---
id: gap-provider-launch-search-owner
title: Encapsulate provider launch metadata and search
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-capability-composition
goal_ac: AC-511
---
## Proposal
Agy launch/profile binding and provider-specific conversation-search parsing are selected by provider-name branches in shared orchestration. Model each variation as a registered provider capability, leaving the route/search service to validate common input, authorize the session, and aggregate results. DSH/owner security rules are not part of this migration and must remain intact.

<!-- dedup-ref --> Separate from gap-session-disposal-coordinator: both touch provider.routes.ts, but disposal unifies shutdown policy while this task moves profile/launch metadata and transcript parsing behind capabilities; their state invariants and contract tests are distinct.

## Plan
Declare an optional launch-metadata capability for providers that require profile/session binding and a conversation-search capability for providers with native transcript parsers. Move Agy-specific writes and Claude/Codex/Agy parser selection behind those implementations. Keep unsupported providers explicit and fail closed. Do not move Git commit-message provider dispatch in this task; it is a separate integration boundary unless a follow-up proves it belongs to this capability family.

## AC
- [x] `npx tsx --test server/modules/providers/tests/provider-launch-search-owner.test.ts` exits 0 and proves Agy profile metadata persists through its capability, native parsers resolve by registered capability, and unsupported search providers are explicit.
- [x] The focused tests include positive and negative controls for profile binding and provider parser selection; a shared caller does not branch on provider ID for these behaviors.
- [x] `npm run typecheck` exits 0 and existing session creation/auth behavior remains unchanged.

## DoD
Agy launch/profile binding and provider-specific conversation search are implemented by provider-owned strategies selected through the registry. The shared route/search orchestration no longer chooses these behaviors by provider ID, and focused positive/negative tests pass without weakening authorization.

## Touches
- tasks/gap-provider-launch-search-owner.md
- server/modules/providers/provider.routes.ts
- server/modules/providers/services/resident-launch-options.service.ts
- server/modules/providers/services/sessions/session-conversations-search.service.ts
- server/modules/providers/tests/provider-launch-search-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- server/shared/tests/architecture-ratchet.baseline.json
- scripts/suite-duration-baseline.tsv

## Evidence

### Implementation
- `server/modules/providers/services/resident-launch-options.service.ts`: read-only
  `PROVIDER_LAUNCH_METADATA` registry keyed by provider id; the agy strategy owns the
  `(model, serviceProfileId)` write and the recorded-profile read. `resolveProviderLaunchMetadata`,
  `bindProviderLaunchMetadata`, `recordedServiceProfileId` delegate; no provider-name branch remains.
- `server/modules/providers/provider.routes.ts`: the `POST /sessions` gateway calls
  `bindProviderLaunchMetadata(provider, sessionId, selection)`; the `provider === 'agy'` write block and
  the direct `sessionProfileBindingDb.write` in the route are gone.
- `server/modules/providers/services/sessions/session-conversations-search.service.ts`: read-only
  `PROVIDER_CONVERSATION_SEARCH` registry (claude/codex/agy), `resolveProviderConversationSearch`,
  `isSearchableProvider`; the if-ladder in `parseSessionMatches`, the `SUPPORTED_PROVIDERS` set and the
  claude-only pre-index in the shared scan loop are replaced by registry lookups. DSH owner filtering
  in `searchConversations` and the route's `assertDshSessionOwner` are untouched.

### Verification (exact commands, exit codes)
- `npx tsx --tsconfig server/tsconfig.json --test server/modules/providers/tests/provider-launch-search-owner.test.ts`
  → 4 pass / 0 fail, exit 0. (The AC's literal command omits `--tsconfig server/tsconfig.json`; every
  provider criterion in this package needs it so `@/…` resolves to `server/*` — the same config the
  suite runner passes. Verified that the unflagged form fails on the pre-existing
  `claude-search-ignores-capture-rows.test.ts` too, so the flag is the runner's, not this file's.)
- Arms proved: (a) agy capability persists and reads the binding, partial selection writes nothing;
  (b) a stray `service_profile_id` on a Claude row reads as absent and a Claude bind cannot overwrite it;
  (c) real `POST /api/providers/sessions` for agy writes through the capability (201 → row carries the
  pair) while the same route for claude with a client-supplied `serviceProfileId` leaves the column NULL;
  (d) one real transcript per registered provider is parsed by its own parser, an opencode transcript
  containing the needle contributes no match, `resolveProviderConversationSearch('opencode')` is
  `undefined`; (e) the three shared callers contain no `=== / !==` branch on claude/codex/agy, with the
  scanner's own positive (both directions) and negative (dsh) controls, and the delegation calls are
  present.
- `npm run typecheck` → exit 0 (all three configs).
- Regression: `provider.routes.test.ts` 12/12, `session-creation-selection.test.ts` 10/10,
  `agy-profile-launch-restore.test.ts` 5/5, `claude-search-ignores-capture-rows.test.ts` 1/1,
  `mcp-session-search-pruning.test.ts` 6/6, `codebuddy-mode-source.test.ts` 4/4,
  `codex-resident-provider-injection.test.ts` 4/4 — all exit 0.
- `server/shared/tests/architecture-ratchet.test.ts` → 9/9 pass (measured providerNameBranches:
  provider.routes 2→1, resident-launch-options 1→0, search service 5→1; the two service files' line
  readings were re-pinned with a RECORDED CHANGE paragraph). `server-import-cycle-budget.test.ts`
  → 16/16 pass; whole-tree `files=923 staticEdges=3764 sccs=[]`, file SCC `[6,3]` unchanged.
  `provider-runtime-contract.test.ts` → 10/10 (provider-test LOC re-pinned 104,458 → 104,936, +478).
  `quay-test-script.test.ts` → 20/20 (duration baseline gained the new file's measured 2553 ms row).

## ADR-007 暗轴
该轴仍暗,理由:本任务只在既有 providers/services 文件内注册能力策略并新增一条同包 import，未新增模块目录或包间依赖环；server-import-cycle-budget 实测 whole-tree files=923/staticEdges=3764/sccs=[]、file SCC=[6,3] 不变，architecture-ratchet violations=0，故没有新的 L_D/L_G 读数。