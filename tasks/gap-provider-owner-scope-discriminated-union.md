---
id: gap-provider-owner-scope-discriminated-union
title: Type provider owner scope as a discriminated union
status: ready
labels:
  - gap
parent: null
children: []
extra:
  schema: execution
depends_on:
  - gap-provider-session-ownership-architecture-closeout
goal_ac: AC-518
---
## Proposal

`ProviderSessionArtifactScope` (`server/shared/types/session-artifact-strategy.ts`) is `{ rootPath; ownerUserId? }`. Its own doc comment says process and owner scopes are never interchangeable, but the type makes both spellings valid, and `synchronizeArtifactFile(ownerUserId: number | undefined, ...)` uses `undefined` for both "process scope" and "refused owner". The persistence layer still chooses owner SQL by provider name (`session-binding.db.ts` and `sessions.db.ts` branch on `provider === 'dsh'`), so the next owner-scoped provider copies the branch instead of declaring a capability.

## Plan

1. Replace the optional field with a discriminated union: `{ kind: 'owner'; ownerUserId: number; rootPath: string } | { kind: 'process'; rootPath: string }`. Update `synchronizeArtifactFile` to take the scope, not a bare `ownerUserId`.
2. Add an explicit owner-scope declaration (for example `ownerScope: 'required' | 'none'`) with fail-closed handling: an unknown provider must not silently read as `none`; it refuses or throws a coded error.
3. Keep DSH authorization explicit: the DB layer may take a boolean for "owner-scoped", but the SQL text and the owner filter stay visible, and the DSH owner-isolation negative control must stay green.
4. Migrate the artifact strategy implementations (dsh, opencode) and their tests; assert the compile-time impossibility in a type-level test and the runtime refusal in a behavioural test.

## AC
- [ ] `npx tsx --test server/modules/providers/tests/provider-owner-scope-contract.test.ts` exits 0: a process scope cannot be passed where an owner scope is required, an unknown provider does not fall back to `none`, and the DSH owner-isolation negative control still passes.
- [ ] `npx tsx --test server/modules/providers/tests/provider-session-artifact-owner.test.ts` exits 0 after the migration.
- [ ] `npm run typecheck` exits 0.

## DoD
Process and owner scopes are unrepresentable as each other at the type level, and the authorization boundary is explicit and fail-closed. The DB layer no longer branches on the provider name to decide whether an owner filter applies, while the SQL and the DSH negative control remain intact.

## Touches
- tasks/gap-provider-owner-scope-discriminated-union.md
- server/shared/types/session-artifact-strategy.ts
- server/shared/types/interfaces.ts
- server/modules/providers/services/sessions/provider-artifact-strategy.ts
- server/modules/providers/list/dsh/sessions/session-artifact-strategy.ts
- server/modules/providers/list/opencode/opencode-session-synchronizer.provider.ts
- server/modules/database/repositories/sessions/session-binding.db.ts
- server/modules/database/repositories/sessions/sessions.db.ts
- server/modules/providers/services/provider-runtime.service.ts
- server/modules/providers/services/sessions/sessions.service.ts
- server/modules/providers/tests/provider-owner-scope-contract.test.ts (new)
- server/modules/providers/tests/provider-session-artifact-owner.test.ts
- server/modules/providers/tests/provider-runtime-contract.test.ts
- scripts/suite-duration-baseline.tsv
