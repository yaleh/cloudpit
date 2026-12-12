# Plan 01: Per-user DSH profiles, credentials and ACP isolation

## Overview

Add per-authenticated-user DSH profile configuration to Settings → Agents → DSH and make the resident ACP lifecycle preserve that user boundary end to end. The exact provider pin remains `@deepseek-ai/dsh@0.2.2-rc.5`, transport remains ACP stdio, one process may multiplex sessions belonging to one user, and Cloudpit's launch overlay must preserve the user's DSH_HOME session root plus `compression:none`.

A Cloudpit account's stable internal user id owns its settings document, write-only API key, DSH_HOME, discovered DSH sessions and resident ACP host scope. The API key stays in a versioned owner-only Cloudpit file; each ACP process captures it in a private DSH `refs.DEEPSEEK_API_KEY` document. Existing session rows and DSH journals have no reliable user attribution. Their migration assigns `user_id = NULL` and does not guess an owner; unowned legacy DSH sessions remain unavailable to user-scoped restore until a separate authorized attribution operation is defined.

## Phases

### Phase 1: Persist session ownership and isolate reusable hosts

#### Objectives

- Establish the authenticated user as the durable owner of each newly created DSH session.
- Enforce owner scope on DSH reads, mutations, websocket controls, native-id mappings and restores before per-user DSH data is introduced.
- Ensure the host manager reuses a multiplexed DSH process only for sessions with the same owner scope.
- Preserve existing DSH rows as unowned rather than assigning them to whichever user next opens them; preserve current shared behavior for non-DSH sessions discovered from shared provider artifacts.

#### Stages

1. **TDD ownership schema and migration.** Add a nullable `user_id` foreign key to DSH-owned rows in `sessions`, including the repository's schema-version/migration path. Add nullable `owner_user_id` to `superseded_provider_sessions` and rebuild its uniqueness contract: old rows remain ownerless; a partial unique index on `(provider_session_id, provider)` where owner is null preserves existing/non-DSH semantics, while an owner-scoped unique index on `(provider_session_id, provider, owner_user_id)` allows identical DSH native ids for different users. In the current initializer, run both ownership migrations only after the final explicit-column sessions rebuild (`migrateAgySessionsToResident` at the end of the sessions migration sequence). Tests start from the prior schema, migrate existing rows to `NULL`, create new owned rows, and verify both uniqueness arms; a regression proves later startups/rebuilds cannot drop the columns. Write failing migration/repository tests first.
2. **TDD DSH session creation propagation.** Trace every authenticated REST, websocket, MCP and restore/create path that can create a DSH app session; persist the authenticated internal user id for DSH rows only. Reject client-supplied owner ids. Other providers continue their current shared-session creation contract. Add positive DSH owner persistence and negative spoof/anonymous cases before implementation.
3. **TDD DSH owner access enforcement.** Add owner-aware DSH list/get/send/edit/control/restore query seams. Authenticated requests may access a DSH row only when `user_id` matches; unowned legacy DSH rows fail closed. Non-DSH rows discovered from shared OS-level artifacts keep the current access behavior and remain `user_id = NULL`. Test same-user DSH access, cross-user DSH refusal, unowned DSH refusal and non-DSH compatibility.
4. **TDD host reuse affinity.** Extend `BindSessionInput`/host records with an explicit owner-derived scope key, sourced from the persisted session row in the provider runtime/restore caller, not a client field or a driver-construction default. `findReusableHost` must match provider, mode and scope key; an unscoped existing provider keeps its current provider/mode behavior. The same user's resident DSH sessions may multiplex; two users must receive different hosts/processes even when provider and mode match. Test same-owner reuse, cross-owner non-reuse and missing-owner refusal at the manager boundary.
5. **TDD restore, native mapping/supersession and watcher identity.** Include owner id in resident restore candidates and every DSH provider-native id path: `assignProviderSessionId`, `getSessionByProviderSessionId`, replacement/rebind, `superseded_provider_sessions` insert/check/delete and session removal. Keep globally unique Cloudpit `session_id` distinct from DSH's `provider_session_id`: upsert DSH journals by `(user_id, provider, provider_session_id)` and create a distinct app id, guarded against concurrent duplicate discovery. Replace the global DSH scan with explicit scans per initialized owner DSH_HOME; enumerate roots from Cloudpit users at startup and register a new root when a user first saves/activates DSH settings. Extend watcher root/event data with the owning id so file events route to that owner's synchronizer. DSH must not share the global `scan_state.last_scanned_at`/orphan-pruning pass across owners: use per-owner cursors. Stage a complete owner's journal scan before writing, then commit staged upserts and that owner's cursor in one transaction; on partial read failure write nothing, preserve the prior cursor/index and do not prune. Serialize watcher-event upserts against that owner's scan commit. Stop scanning/watching the legacy shared root as if it belonged to every user. Test restore launches the same owner's scope, same native ids in two homes remain distinct through assignment/replacement/supersession, duplicate events are idempotent, newly activated roots are watched, partial failures do not cross-prune, and unowned legacy rows/journals fail closed.

#### Acceptance Criteria

- A migration from the checked-in prior schema preserves all old rows with `user_id IS NULL`; no row is silently assigned.
- Every authenticated new-session path stores the server-authenticated user id and ignores/refuses caller-supplied ownership.
- Cross-user reads, sends, controls and restores for owned DSH sessions fail closed; same-user DSH access continues to work. Ownerless legacy DSH sessions fail closed.
- The host manager permits same-user DSH multiplexing but never binds two DSH owner scopes to one host, even when provider/mode match.
- DSH native-session lookup, assignment, restore, replacement and supersession paths include owner scope; equal native ids under different owners remain distinct. Existing ownerless supersession rows stay ownerless; non-DSH uniqueness remains `(provider_session_id, provider)`, while DSH owner-scoped retirements use `(provider_session_id, provider, owner_user_id)`.
- Non-DSH sessions discovered from shared provider artifacts retain their existing shared access behavior; other provider behavior remains unchanged under tests.
- `npm run typecheck` and all touched server tests pass.

#### Dependencies

None. This phase changes shared session and host contracts and must pass before any per-user credential path is exposed.

### Phase 2: Per-user DSH profile store and authenticated API

#### Objectives

- Store one strict DSH endpoint profile and write-only API key for each authenticated Cloudpit user.
- Keep profile data and owner-only secret files physically separated by stable internal user id.
- Preserve atomic updates, expected-revision conflict handling, blank-key retention and explicit removal.

#### Stages

1. Add source tests for service root/user id resolution, per-user path separation, defaults, official/LiteLLM URL validation, strict schema, write-only secret state and stale revision conflicts.
2. Implement a user-keyed profile document and versioned mode-0600 secret file below a mode-0700 account directory. Stage new secret, atomically switch that user's profile pointer, then clean the old secret; roll back an unreferenced staged file on profile write failure.
3. Mount GET/PUT beneath the authenticated `/api/settings/dsh/profile` route. Derive user id from authenticated middleware state only; test two users against the production router and verify neither can read/write the other's profile, secret state or revision.
4. Keep the native `$DSH_HOME/.credentials.yaml` untouched and make all settings read/write tests use isolated roots and synthetic keys.

#### Acceptance Criteria

- Two users resolve different settings paths, secrets directories and revisions; a key written by one user is not observable through the other's API.
- GET and successful PUT return no secret value or secret-file path; password-field input is write-only.
- Secret rotation/removal ordering and CAS conflict behavior are verified, including concurrent stale writers.
- Official profile uses `https://api.deepseek.com/anthropic`; LiteLLM accepts only the validated Messages-compatible endpoint forms.

#### Dependencies

Phase 1.

### Phase 3: User-scoped DSH_HOME, per-user ACP hosts and credentials

#### Objectives

- Resolve the DSH_HOME, endpoint and key from the persisted owner of the target session.
- Make same-user sessions share one ACP process while separate users get distinct homes, credentials and processes.
- Keep secrets out of argv, inherited environment, profile/settings JSON, session rows and logs.

#### Stages

1. Write launch tests for each endpoint mode and the complete overlay: per-user DSH_HOME persistence root, `compression:none`, selected `deepseek-official` model, `llm-deepseek` baseURL/API-key ref and DSH `credentials.path`.
2. Keep the registry's provider instance but remove its fixed DSH_HOME/profile capture: carry the persisted owner into `ProcessHost.scopeKey` through the host manager's binding input and restore path. At `startHost(host)`, resolve that scope to the owner's DSH_HOME, profile and secret as one launch snapshot; do not accept a client-provided home/path.
3. Materialize a unique mode-0700 per-host directory and mode-0600 DSH credential file with `version: 1 / refs / DEEPSEEK_API_KEY`. Remove `DEEPSEEK_API_KEY` and `DEEPSEEK_BASE_URL` from the ACP child environment. Fail before process start for an owner/profile/key mismatch.
4. Make resident host reuse match the stable owner scope so one user can multiplex and another cannot join. Apply bounded process-group shutdown before deleting host credentials. Record a non-secret process identity and reconcile stale host directories only when process absence is proven.
5. Replace DSH's global synchronizer/watcher path with owner-tagged per-user home scans and file-event routing. Enumerate initialized roots at service startup, register the owner's root on first profile save/activation, and keep DSH per-owner scan cursors/pruning separate; a failed owner scan must not advance its cursor or prune rows. Make native DSH discovery idempotent via `(user_id, provider, provider_session_id)` while keeping Cloudpit `session_id` globally unique and separate. Replace `DshProviderModels`' singleton `availableModels/currentModelId` cache with owner-keyed configOptions; authenticated supported-model reads receive the owner scope, and `getCurrentActiveModel(sessionId)` derives owner from the session row. Prove concurrent users with distinct options do not overwrite each other's readings, and equal native ids create distinct Cloudpit app sessions.

#### Acceptance Criteria

- Same-user DSH sessions share one ACP pid; two users run separate ACP pids with separate DSH_HOME, profile and credential paths.
- The saved key is never present in argv, process environment, ACP frames, logs, session rows, GET/PUT readback or profile JSON; generated DSH credential files have owner-only modes.
- The generated overlay restates `root: !!js dshHomePath('sessions')` and `compression: none`, configures the selected baseURL/model and points the credentials bundle to the correct per-host file.
- A host for user A never reads user B's profile or session journal; restore/discovery preserve this property.
- Host credential files are removed after confirmed shutdown; ambiguous/live orphan records are preserved and reported without exposing secret values.
- The exact package pin and ACP stdio transport remain unchanged.

#### Dependencies

Phases 1 and 2.

### Phase 4: Settings UI and DSH account action

#### Objectives

- Let each authenticated user configure their own official or LiteLLM-compatible route in Settings.
- Remove the misleading generic `dsh` login command and disclose the same-OS-account limitation accurately.

#### Stages

1. Add UI tests for initial load, both modes, blank password, blank-key preservation, explicit removal, revision conflict, reload and user-specific profile isolation.
2. Add the DSH profile hook/panel under the DSH provider's Settings descriptor, with official endpoint, conditional LiteLLM URL, model id, write-only key, stored/missing state and pending-next-host status.
3. Replace DSH's fake CLI login action through provider descriptor data; keep configuration on the Settings surface.
4. Add English locale strings and rely on the existing i18n fallback policy; verify locale-key and provider descriptor tests.

#### Acceptance Criteria

- The profile panel never renders a key, starts with an empty password field and clears it after save.
- Blank key save preserves the existing key; explicit removal clears only the signed-in user's key.
- Another account's UI/API cannot observe this user's profile or revision.
- Copy explains that changes apply to new ACP hosts and that same-OS-account DSH tools can access that account's host files.
- DSH does not launch `dsh` as an interactive login command.

#### Dependencies

Phases 1–3.

### Phase 5: Isolated real ACP acceptance and build

#### Objectives

- Prove the real pinned DSH ACP process starts with the per-user profile and reaches a compatible Messages endpoint.
- Keep official and LiteLLM external endpoint evidence separate and honest about missing credentials/access.

#### Stages

1. Run an isolated Cloudpit instance with temporary database, two authenticated fixture users, and separate DSH_HOME roots. Exercise settings read/write and create sessions for both; prove same-user multiplexing and cross-user host separation.
2. Against an authorized official DeepSeek credential, send a real prompt and capture only sanitized route/status evidence. Against an authorized LiteLLM Messages-compatible endpoint, independently verify the request path/auth header/model and response transcript. Never treat a local fake as upstream acceptance.
3. Verify user A key/profile rotation does not affect user B or an already-running host; verify stale/unowned legacy sessions remain unavailable absent attribution.
4. Run focused suites, `npm run typecheck`, lint and `npm run build`; compare both build fingerprints to the tested source SHA. Do not restart the active production service in this feature implementation; deployment/restart remains a separate safe action.

#### Acceptance Criteria

- The exact pinned DSH ACP process sends and receives a real request through each authorized route; unavailable upstream/key leaves that route not-evaluated, not passed.
- Two-user isolation, write-only secret behavior, same-user multiplexing, process separation and `compression:none` are demonstrated with an isolated real process/Cloudpit root.
- Both client/server production builds and all relevant tests pass; running service deployment is not claimed until a separately safe restart is performed and read back.

#### Dependencies

Phases 1–4.
