/**
 * The provider runtime contract across agy/codebuddy/dsh
 * (gap-provider-runtime-contract-suite).
 *
 * This file is the single registration point: each fixture below is one
 * provider's runtime facts plus the fake-CLI drivers its sibling helper already
 * ships. `defineProviderRuntimeContractSuite` then asserts every contracted
 * runtime behaviour ONCE, looping all three fixtures — identity, read facets,
 * version guard, sandbox isolation, ACP handshake, prompt turn and permission
 * decision.
 *
 * Provider-specific measured protocol details (headless event order, exact
 * reject families, transcript schemas, model catalogs) deliberately stay in
 * `agy-contract.test.ts`, `codebuddy-contract.test.ts`, `dsh-contract.test.ts`
 * and the other provider files; this suite pins only what the three share.
 *
 * Negative control: `createBrokenFixture` drops the version guard, and the
 * evaluator must report both refusal arms (drift and empty) red. Restoring the
 * fixture makes them green again, which proves the leg is load-bearing rather
 * than vacuous.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { MEASURED_AGY_VERSION, createFakeAgySandbox, runFakeAgy, spawnFakeAcpTransport } from './helpers/fake-agy-executable.js';
import {
  MEASURED_CODEBUDDY_VERSION,
  assertMeasuredCodebuddyVersion,
  createFakeCodebuddySandbox,
  runFakeCodebuddy,
  spawnFakeCodebuddyAcp,
} from './helpers/fake-codebuddy-executable.js';
import {
  MEASURED_DSH_VERSION,
  assertMeasuredDshVersion,
  createFakeDshSandbox,
  runFakeDsh,
  spawnFakeDshAcp,
} from './helpers/fake-dsh-executable.js';
import {
  defineProviderRuntimeContractSuite,
  evaluateProviderRuntimeContract,
  measureProviderTestLoc,
  type ProviderRuntimeContractFixture,
  type RuntimeContractSandbox,
} from './helpers/providerRuntimeContract.js';

const TESTS_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));

/**
 * The provider test corpus may shrink, never grow: every contracted behaviour
 * was moved into this one suite instead of being re-asserted per provider.
 * Lowering the budget is the expected direction; raising it needs the same
 * review a new provider row gets.
 *
 * Baseline at introduction: 98,443 lines excluding this ratchet file itself,
 * measured after merging develop so the reading is not stale. The shared suite
 * replaced 164 duplicated envelope lines in the per-provider files; the
 * remaining gap to the task's 65,000 target is listed in the task body as
 * unimplemented, because it cannot be closed by deleting assertions (AC3
 * forbids that trade).
 *
 * Re-pinned to 98,492 after the next develop merge and the coverage
 * restoration: develop's `claude-resident-addressable.test.ts` edit added a
 * net 2 lines, and the deleted `~/.gemini`/`~/.dsh` isolation, empty-version
 * and dsh resident-only refusal assertions moved into the shared contract leg
 * (plus one dsh-specific test) instead of staying as per-provider copies.
 * The budget follows the merged corpus.
 *
 * Re-pinned to 98,643 after `codebuddy-permission-bridge.test.ts` gained the
 * two subscribe-fan-out regression arms: (o) drives the real bridge, provider
 * registry and WebSocket `chat.subscribe`/`chat.permission-response` handlers
 * end to end, and (p) pins first-record-wins ordering on the aggregator. These
 * are new behaviour asserts for this provider, not a copied provider file, so
 * the merged corpus grew by a net 151 lines. The only-shrinks rule still binds
 * the corpus going forward.
 *
 * RECORDED CHANGE (2026-12-13, gap-temporary-projects-cleanup-center):
 * re-pinned 98,643 → 98,973. The cleanup task added three real behaviour test
 * files to this directory — `session-synchronizer-exclusions.test.ts`,
 * `bulk-session-maintenance.test.ts` and `provider-env-isolation.test.ts` —
 * plus the `ephemeralKind` shape arm in `sessions.service.test.ts`. Those are
 * new asserts for this task's sync-exclusion / bulk-maintenance / env-isolation
 * behaviour, not copied provider files; the only-shrinks rule still binds.
 * The final 91 lines are the merged develop codebuddy model-catalog probe
 * tests (`codebuddy-model-catalog.test.ts`), measured after the pre-exit
 * `git merge develop`, so the reading is the merged corpus, not a stale one.
 *
 * RECORDED CHANGE (2026-12-13, gap-codebuddy-read-side-supersession-explicit-intent):
 * re-pinned 98,973 → 99,124. The task added the read-side projection arms to
 * `codebuddy-read-facets.test.ts` (152 lines added, one replaced): explicit
 * `chat.edit-send` intent writes exactly one ledger row, the read projection
 * hides U1/M only when the anchor has a later user row, plain `chat.send`
 * writes nothing, and the projection does not infer from text similarity. Those
 * are new behaviour asserts for this provider, not a copied provider file, so
 * the merged corpus grew by a net 151 lines. The only-shrinks rule still binds
 * the corpus going forward. Measured after the pre-exit `git merge develop`,
 * so the reading is the merged corpus, not a stale one.
 *
 * RECORDED CHANGE (2026-12-13, gap-codebuddy-rewind-sidecar-backup):
 * re-pinned 98,973 → 99,272. The sidecar-backup task extended two existing
 * provider test files — `codebuddy-rewind-transport.test.ts` (sidecar bytes,
 * the duplicate-edit arm and the failure-closed arm) and
 * `codebuddy-edit-rewind.test.ts` (the `.jsonl.bak` index exclusion through
 * `listCodebuddyTranscripts`, the synchronizer and the real rewind path) —
 * with real behaviour asserts for this provider's edit path, not a copied
 * provider file. This branch read 99,121 before the pre-exit merge; develop
 * landed the read-side task in the meantime (99,124 on its own tree), and
 * 99,272 is the measured corpus AFTER `git merge develop`, so the reading is
 * the merged corpus, not a stale one. The only-shrinks rule still binds.
 *
 * RECORDED CHANGE (2026-12-13, gap-agy-direct-edit-storage-transaction):
 * re-pinned 99,272 → 99,918. The agy direct-edit storage transaction added
 * three real behaviour test files — the transaction test, the interruption /
 * recovery test and their synthetic measured-shape fixtures — for private-store
 * truncation, FTS/search consistency, interruption recovery and subagent prefix
 * semantics. Those 640 lines are this provider's new write-path asserts, not
 * copies of another provider file. A further 6 lines extend
 * `agy-read-facets.test.ts` so its no-per-conversation-DB read invariant is
 * scoped to the read path (the separately owned writer must open that
 * database). Measured after the pre-exit `git merge develop`, so the reading is
 * the merged corpus, not a stale one. The only-shrinks rule still binds.
 *
 * RECORDED CHANGE (2026-12-13, gap-codebuddy-incomplete-turn-marker-edit-action):
 * re-pinned 99,918 → 100,121. The interruption-marker task added the U1 →
 * M(status:"incomplete") → U2 arm to `codebuddy-read-facets.test.ts` (the
 * normalize fallback and the fetchHistory reading, running:true withheld) and
 * to `codebuddy-edit-rewind.test.ts` (the shipped edit preparation driven
 * through the fake rewind, control `user_message_id`, disk truncation and the
 * post-reload read) — 203 net lines of new behaviour asserts for this
 * provider's interruption path, not a copied provider file. Measured AFTER the
 * pre-exit `git merge develop` (agy's write-path task had landed 99,918), so
 * the reading is the merged corpus, not a stale one. The only-shrinks rule
 * still binds the corpus going forward.
 *
 * RECORDED CHANGE (2026-12-13, gap-codebuddy-fork-from-assistant-answer):
 * re-pinned 100,121 → 100,983. The fork task added the real behaviour criterion
 * `codebuddy-fork.test.ts` (argv/file evidence, anchor cut + ACP replay, the two
 * exit-0 negative arms, timeout kill, sidecar copy/rewrite, and the
 * sessionsService row), the per-turn anchor arms in `codebuddy-read-facets.test.ts`,
 * and the real-app fork arm in `codebuddy-real-app-acceptance.test.ts` (two
 * rounds, the fork button, a branch-only follow-up, raw ACP replay, argv and
 * source-sha readings). These are new fork-path asserts for this provider, not
 * a copied provider file; the only-shrinks rule still binds going forward.
 * Measured after the pre-exit `git merge develop`, so the reading is the merged
 * corpus, not a stale one.
 *
 * RECORDED CHANGE (2026-12-14, gap-bulk-session-resident-skip-live-host):
 * re-pinned 100,983 → 101,080. The bulk-session task added the three-arm
 * behaviour criterion to `bulk-session-maintenance.test.ts` — a dead resident
 * deleted, a live resident (real `sessionHostManager.openHost` + passive
 * driver) skipped as `live-host`, a running run skipped as `running` — plus the
 * `skippedByReason` exact-count arms (`notFound` / `notOwner`) and the
 * close-the-host positive control that proves protection comes from the process,
 * not the stored mode. These are new asserts for this path, not a copied
 * provider file; the only-shrinks rule still binds going forward. Measured after
 * the pre-exit `git merge develop`, so the reading is the merged corpus.
 *
 * RECORDED CHANGE (2026-12-14, gap-agy-checkpoint-metadata-rewind):
 * re-pinned 101,080 → 101,194 after the merge with the bulk-session change
 * measured both corpora together. The task makes agy's retained `gen_metadata`
 * checkpoint editable through the shipped path. The new asserts decode the
 * generation→step response-id mapping, prove the target/suffix records are
 * pruned while pre-anchor records stay byte-identical, prove a real retained
 * checkpoint is edited without fixture surgery, and prove unresolved/opaque
 * records still refuse before mutation — in `agy-session-history-edit.test.ts`,
 * `agy-session-history-edit.fixtures.ts` (the measured generation-record shape)
 * and `agy-direct-edit-send.test.ts`. These are new real-behaviour asserts for
 * this provider, not copies of another provider file; the only-shrinks rule
 * still binds going forward. Measured after the pre-exit `git merge develop`,
 * so the reading is the merged corpus, not a stale one.
 *
 * RECORDED CHANGE (2026-12-14, gap-agy-private-store-rewrite-core): re-pinned
 * 101,194 → 101,413. The extraction added one real criterion file,
 * `agy-private-store-rewrite-core.test.ts`: byte-for-byte equality of
 * `rewriteConversation(replace-user-step/in-place)` and `applyEdit` across both
 * transcripts, both chunk streams, SQLite steps/parent_references/gen_metadata,
 * summary/FTS and the journal; the `keep-through-turn` cut before the next
 * turn's first USER_INPUT with the anchor turn retained and no replacement; the
 * `replace-user-step` cut at the anchor; and the branch arm writing nothing.
 * These are new real-behaviour asserts for this provider's shared write path,
 * not copies of another provider file; the only-shrinks rule still binds.
 * Measured in this worktree before the pre-exit `git merge develop`.
 *
 * RECORDED CHANGE (2026-12-14, gap-agy-private-store-fork): re-pinned
 * 101,413 → 101,644 (measured AFTER the pre-exit `git merge develop`). The
 * branch-fork materializer added one real criterion file,
 * `agy-private-store-fork.test.ts`, plus generation/child-reference seams in
 * `agy-session-history-edit.fixtures.ts`: a `session/new`-allocated target id, a
 * consistent copy of the whole private store, the anchor turn (answer and tool
 * result) retained while the next turn and tail vanish from both logs, both chunk
 * streams, steps/parent_references/gen_metadata and summary/FTS; the source's
 * file and logical fingerprints unchanged; a prefix-only reload; and a second
 * fork of the target. These are new real-behaviour asserts for this provider's
 * write path, not copies of another provider file; the only-shrinks rule binds.
 *
 * RECORDED CHANGE (2026-12-14, gap-agy-fork-provider): re-pinned
 * 101,644 → 102,276. The user-facing branch facet added the new real criterion
 * `agy-fork-provider.test.ts` (per-turn fork anchors, running/unfinished-tool
 * withholding, the assistant-step→typed-prompt mapping, a private-store copy
 * that sends zero ACP `session/fork` frames, the inherited app row with
 * model/effort/permission/lifecycle/service_profile, the untouched source
 * store/profile/transcript, the capability-gate negative control, and every
 * refusal leaving no app row) plus the anchor extension in
 * `agy-read-facets.test.ts` and the agy `fork` facet in this contract's own
 * fixture table. These are new real-behaviour asserts for this provider, not
 * copies of another provider file; the only-shrinks rule still binds.
 * RECORDED CHANGE (2026-12-14, gap-agy-fork-real-acceptance): re-pinned
 * 102,276 → 103,169. The AC-507 real acceptance added the new real-app
 * criterion `agy-fork-real-app-acceptance.test.ts`: an isolated app boots the
 * real agy 1.5.30 gateway profile, runs two turns, forks the first answer
 * through the shipped control, asserts the branch replays only that turn and
 * answers a follow-up from it, reloads/searches/reads token usage, forks the
 * branch again, verifies the source store is byte-identical and the product
 * emits no ACP `session/fork` frame. The branch materializer's generation
 * prune and target-identity restore are covered there and in the existing
 * `agy-private-store-fork.test.ts`. These are new real-behaviour asserts for
 * this provider's fork path, not copies of another provider file; the
 * only-shrinks rule still binds.
 * RECORDED CHANGE (2026-12-14, gap-ac507-acceptance-build-freshness-rebuild-stale-dist):
 * re-pinned 103,169 → 103,302. The AC-507 acceptance gained a gate-free
 * `(build)` arm covering the dist freshness decision table (reuse only when
 * both build-info fingerprints name HEAD; rebuild on a stale/missing/corrupt
 * fingerprint, a missing artifact, or an empty HEAD) and the real arm's
 * HEAD-aware evidence-write split. No provider behaviour is copied; the added
 * lines are the freshness meter's own acceptance.
 * RECORDED CHANGE (2026-12-14, gap-agy-edit-replacement-containment):
 * re-pinned 103,302 → 103,391. `agy-session-history-edit.test.ts` gained the
 * containment/equality transaction arms and the `rewriteProtobufText` unit
 * cases (append / prepend / middle / equality / non-leaf refusal / inert empty
 * or identical edit). These assert this provider's own edit store behaviour;
 * no shared helper behaviour is duplicated.
 * RECORDED CHANGE (2026-12-15, gap-test-sh-perfile-failure-token):
 * re-pinned 103,391 → 103,647. develop grew the measured corpus by 256 lines
 * after the last pin: `agy-fork-retired-acp-session-fork.test.ts` (real-behaviour
 * acceptance for the retired ACP session/fork path, 36c935d01) plus the
 * codebuddy model-catalog and capability-measurement arms (341ad4110). These
 * are new real-behaviour asserts for this provider surface, not copies of
 * another provider file; the only-shrinks rule still binds.
 * RECORDED CHANGE (2026-12-15, custom-claude-model-effort-phase1-backend):
 * re-pinned 103,647 → 103,651. Adding `effortLevels` to the capability matrix
 * and `effort_values`/`effort_default` to `provider_models` changed two shapes
 * that existing tests pin field by field, so their fixtures gained exactly the
 * new fields (`codebuddy-frontend.test.ts`, `dsh-frontend.test.ts`, the
 * `EXPECTED_SHAPE`/`DROPPED_COLUMNS` tables in `migrations-ensure-columns.test.ts`
 * and the column list in `provider-models.db.integration.test.ts`). Those are
 * updates to shipped pins for a changed contract, not new provider behaviour or
 * a copied provider file; no shared helper behaviour was duplicated, so the
 * shared-suite rule does not apply. The budget is the merged-corpus reading
 * (this branch plus develop) excluding the ratchet file itself. The only-shrinks
 * rule still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, custom-claude-model-effort-phase3-tests):
 * re-pinned 103,651 → 104,236 (+585). Phase 3 adds the effort readings to
 * `provider-models.service.test.ts`, `provider.routes.test.ts`,
 * `model-spawn-env.test.ts` and `session-creation-selection.test.ts` (DB codec,
 * service vocabulary, route negatives, SDK → wire body). These are new
 * real-behaviour asserts for the same provider surface, not copies of another
 * provider file and not shared-helper duplication; the only-shrinks rule still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-capability-composition):
 * re-pinned 104,236 → 104,458 (+222; the helper counts the trailing newline,
 * so the 221-line file reads 222). `provider-descriptor-consistency.test.ts`
 * drives the real registry through `resolveProviderDescriptor` for every
 * registered provider (declared-capability vs mounted-facet agreement in both
 * directions, the debug runtime composition in a child process) and reads the
 * host-manager injection at the composition root. These are new real-behaviour
 * asserts for the descriptor contract, not a copy of another provider file and
 * not shared-helper duplication (the reusable contract suite stays in
 * `helpers/providerRuntimeContract.ts`); the only-shrinks rule still binds the
 * corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-session-artifact-owner): re-pinned
 * 104,458 → 104,688 (+230). `provider-session-artifact-owner.test.ts` is the
 * focused criterion for provider-owned session artifacts (strategy selection,
 * DSH owner-scope positives/negatives, OpenCode database-vs-JSONL matching);
 * the DSH transcript fixture now mounts the strategy beside its synchronizer.
 * These assert behaviour the shared services newly delegate to providers — not
 * copies of a provider file and not helper duplication (the reusable contract
 * suite stays in `helpers/providerRuntimeContract.ts`); the only-shrinks rule
 * still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-ac512-bare-tsx-descriptor-probe):
 * re-pinned 104,458 → 104,595 (+137). AC-512's goal criterion runs this file's
 * sibling `provider-descriptor-consistency.test.ts` with the literal bare
 * command from the repo root, where the root tsconfig maps the alias to
 * `src/*`. Its value imports moved into the child probe it already spawned and
 * the parent now parses the child's JSON reading, so the file no longer dies
 * at module evaluation; the added lines are that reading's typed shape and
 * per-test parsing/assertions, not a copy of another provider file and not
 * shared-helper duplication. Only-shrinks still binds going forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-launch-search-owner):
 * re-pinned 104,458 → 104,936 (+478; the helper counts the trailing newline, so
 * the 477-line file reads 478). `provider-launch-search-owner.test.ts` drives the
 * launch-metadata and conversation-search capability registries: agy's binding
 * positive/negative arms, the two line/branch negative controls, the
 * session-creation ROUTE persisting through the capability (and a provider
 * without one refusing to write), one real transcript per native parser, an
 * unsupported provider staying unsearchable, and the shared-caller source
 * reading with the scanner's own controls. These are new real-behaviour asserts
 * for this provider surface, not a copy of another provider file and not
 * shared-helper duplication; the only-shrinks rule still binds the corpus going
 * forward.
 * MERGED UNION (2026-12-15): five additive deltas on the same 104,458 base —
 * the artifact-owner criterion (+230), develop's AC-512 rewrite (+137),
 * develop's launch-search criterion (+478), develop's disposal coordinator
 * criterion (+338; the helper counts the trailing newline, so the 337-line
 * file reads 338) and this branch's AC-511 criterion (+231) — compose to the
 * measured merged corpus reading below (105,872); the touched test files are
 * disjoint.
 * RECORDED CHANGE (2026-12-15, gap-session-disposal-coordinator):
 * `session-disposal-coordinator.test.ts` drives the single-session and bulk
 * archive/delete entry points through the one disposal policy: idle, active
 * per-run (refused), resident host (released before the row moves), failed
 * host close (row and identity retained), and the close → files → row → event
 * ordering, all against the real session service and host manager. These are
 * new real-behaviour asserts for this provider surface, not a copy of another
 * provider file and not shared-helper duplication; the only-shrinks rule still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-ac511-bare-tsx-launch-search-probe):
 * re-pinned 105,641 → 105,872 (+231; the 708-line file reads 709 after the
 * trailing newline, up from 477/478). AC-511's goal criterion runs
 * `provider-launch-search-owner.test.ts` with the literal bare command from the
 * repo root, where the root tsconfig maps `@/*` to `src/*`. Its production
 * imports and the arms (a)-(d) behaviour readings moved into the child probe it
 * spawns under `server/tsconfig.json`, and the parent now parses the child's
 * JSON reading, so module evaluation no longer dies with
 * `ERR_MODULE_NOT_FOUND`. The added lines are that reading's typed shape, the
 * probe's setup/teardown and the parent's per-test assertions — not a copy of
 * another provider file and not shared-helper duplication. Only-shrinks still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15,
 * gap-provider-session-artifact-test-tsconfig-self-registration):
 * re-pinned 105,872 → 105,888 (+16; the 223-line
 * `provider-session-artifact-owner.test.ts` reads 239 after this change). AC-510's
 * goal criterion is that file's literal bare command from the repo root, which
 * passes no `--tsconfig`, so tsx resolves `@/` against the root tsconfig and maps
 * it to `src/*`; module evaluation died with `ERR_MODULE_NOT_FOUND` before the
 * first test. The file now registers `server/tsconfig.json` through
 * `tsx/esm/api` before its `@/` value imports. The added lines are that
 * registration, its imports and the comment stating why — no assertion, fixture
 * or printed reading changed, and this is not a copy of another provider file
 * nor shared-helper duplication. Only-shrinks still binds the corpus going
 * forward.
 * RECORDED CHANGE (2026-12-15, gap-ac509-bare-tsx-disposal-coordinator-test):
 * re-pinned 105,888 → 105,904 (+16 on top of AC-510's +16; the two sibling
 * self-registrations compose after merge). AC-509's goal criterion runs
 * `session-disposal-coordinator.test.ts` with the literal bare command from the
 * repo root, where the root tsconfig maps `@/*` to `src/*`. The file now
 * registers `server/tsconfig.json` through `tsx/esm/api` before evaluating its
 * `@/` value imports (which became top-level dynamic imports; the type-only
 * imports stay static and are erased), so module evaluation no longer dies with
 * `ERR_MODULE_NOT_FOUND`. The five behaviour arms are unchanged — the added
 * lines are the registration call and the import restructure, not a copy of
 * another provider file and not shared-helper duplication. Only-shrinks still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-capability-lookup-soundness):
 * re-pinned 105,904 → 106,129 (+225). The task adds one real criterion file,
 * `provider-capability-lookup-soundness.test.ts` (219 lines, 220 after the
 * trailing newline): four arms that read the honest capability lookup, the
 * debug-provider 409 (never a TypeError) and a runtime-declared provider
 * honoured through the resolver. The remaining +5 lines are the `NonNullable`
 * alias in `provider-capability-truth-drift.test.ts`, whose `CapabilityRow`
 * derives from the now-honest return type. These are new behaviour asserts for
 * this task, not copies of another provider file and not shared-helper
 * duplication; only-shrinks still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-artifact-strategy-failure-surface):
 * re-pinned 105_904 → 106_069 (+165). `provider-artifact-strategy-failure.test.ts`
 * is the focused criterion for the artifact-strategy failure surface: a
 * not-installed registry keeps the declared process roots without reporting a
 * failure, a throwing `listScopes` is REPORTED per provider while the surviving
 * providers' roots still come through, the same failure reaches the watcher's
 * root set, and a non-Error throw still carries a readable reason. It is a new
 * real-behaviour criterion for this surface, not a copy of another provider
 * file and not shared-helper duplication; the only-shrinks rule still binds the
 * corpus going forward. The remaining +15 lines make
 * `session-synchronizer-coalescing.test.ts` self-register `server/tsconfig.json`
 * so its bare criterion command runs at all (the import restructure is the
 * registration, not new assertions).
 * MERGE NOTE (2026-12-15): the sibling RECORDED CHANGES below compose after
 * this merge. The budget is the union corpus measured on the merged tree, not
 * either branch's stale reading; the final pin below is the re-measured union.
 * RECORDED CHANGE (2026-12-15, gap-provider-owner-scope-discriminated-union,
 * debug-scope regression fix): re-pinned 106,656 → 106,660 (+4). The first
 * fan-in suite red-ed `mcp-session-lifecycle.test.ts` because the fail-closed
 * owner-scope declaration read the registry-mounted `debug` provider (its id
 * lives outside the `LLMProvider` union) as owner-scoped, so every debug
 * session creation refused with `SESSION_OWNER_REQUIRED`. The +4 lines are the
 * criterion's explicit `debug` process-scope arm — the guard that keeps that
 * regression from returning — not a copy of another provider file and not
 * shared-helper duplication; only-shrinks still binds the corpus going
 * forward.
 * RECORDED CHANGE (2026-12-15, gap-provider-registration-single-surface):
 * re-pinned 106,660 → 107,042 (+382). `provider-registration-single-surface.test.ts`
 * is this task's focused criterion: every registered provider's launch/search/
 * artifact/driver facet resolves to the object it mounts, a synthetic provider
 * registered through the test seam is served from its own facets and forgotten
 * once unregistered, the two shared callers carry no provider-keyed table (with
 * the scanner's own positive and unrelated-literal controls), and the
 * capability union names exactly the registered set. `provider-launch-search-owner.test.ts`
 * now reads the moved facets through the registry door, and the
 * `agy-profile-launch-restore.test.ts` stand-in mounts the real provider-owned
 * launch-metadata strategy instead of relying on the deleted shared table. These
 * are new real-behaviour asserts for this surface, not a copy of another
 * provider file and not shared-helper duplication; the only-shrinks rule still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-session-execution-coordinator):
 * re-pinned 107,042 → 107,435 (+393), measured on the merged tree.
 * `session-execution-coordinator.test.ts`
 * is the criterion for the one session-level execution policy start, mode
 * change, interruption and disposal share. It drives the real
 * `providerRuntimeService.run` (resident and per-run dispatch), the real
 * `sessionsService.switchSessionLifecycleMode` against the real host manager and
 * repository (close-before-write ordering, no-op, busy refusal), the real
 * `createChatControlService(...).abort`, and the coordinator's disposal
 * delegation; the negative control pins that a refused mode change writes no row
 * and closes no host. These are new behaviour asserts for this surface, not a
 * copy of another provider file and not shared-helper duplication; the
 * only-shrinks rule still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-15, gap-agy-1-5-31-measured-layout-fork-acceptance):
 * re-pinned 107,435 → 107,451 (+16), measured on the task tree. The added lines
 * are the synthetic `9.9.9` negative controls in
 * `agy-private-store-fork.test.ts` and `agy-session-history-edit.test.ts`: an
 * unmeasured build must be refused at both the fork and rewrite entries before
 * a byte changes, so the explicit measured version set cannot be widened by
 * accident. These are real refusal asserts for this surface, not copied
 * provider code; only-shrinks still binds going forward.
 * RECORDED CHANGE (2026-12-16, gap-transcript-claude-history-block-identity):
 * re-pinned 107,451 → 107,567 (+116), measured on the merged tree.
 * `claude-stream-block-key.test.ts` gains the history half of the block
 * identity: the persisted assistant row carries the stateless
 * `<message.id>:<partIndex>` key equal to the live frame's, a writer holding an
 * open block does not leak its key into a concurrent history normalize, the
 * `tool_use`/`tool_result` pair shares one key, and the mid-turn tail-window
 * negative control (no turn-opening user row) retires the live copy instead of
 * drawing it twice. These are real behaviour asserts for this surface, not a
 * copy of another provider file and not shared-helper duplication; the
 * only-shrinks rule still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-16, gap-transcript-agy-durable-turn-identity):
 * re-pinned 107,451 → 107,599 (+148), measured on the merged task tree. The
 * added lines are the restart-alignment arms in `agy-turn-segments.test.ts`
 * (a REAL fresh fake `agy acp` process that `session/load`s a transcript
 * ending at step 8 and must mint the same turn half the history read stamps,
 * plus its distinct-turn negative control), the opening-row step identity
 * asserts in `agy-contract.test.ts`/`agy-transcript-projection.test.ts`, and
 * the fake's measured `session/load` step continuation. These are new
 * real-behaviour asserts for this provider surface, not a copy of another
 * provider file and not shared-helper duplication; the only-shrinks rule still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-16, develop merge of the two re-pins above):
 * re-pinned 107,599 → 107,715 (+116), measured on the merged tree — the two
 * task trees' additions are disjoint, so the merged corpus is their union
 * (107,451 + 116 + 148). No further growth is claimed here.
 * RECORDED CHANGE (2026-12-16, gap-routine-architecture-analysis-god-package-agy-host-resident-turn-clusters):
 * re-pinned 107,715 → 107,716 (+1), measured on the merged tree. The
 * god-package split moved `agy-builtin-models.ts` under `host/catalog/`, so the
 * source-scan pin in `agy-builtin-models.test.ts` gained the `'catalog'` path
 * segment (one line). That is the required path update for the move, not a
 * copied provider file and not new shared-helper duplication; the only-shrinks
 * rule still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-17, gap-develop-baseline-fix-20261216t0836z):
 * re-pinned 107,716 → 107,745 (+29), measured on the merged tree. The added
 * lines are the suite-HOME isolation guards in this directory's
 * `session-rename-writeback.test.ts` (+17: clear/restore `CLAUDE_CONFIG_DIR` so
 * the isolated suite home cannot hijack the provider SDK's transcript lookup)
 * and `session-synchronizer-exclusions.test.ts` (+12, incl. re-indent: pin HOME
 * to the checkout for the real-home default criterion). These are conditional
 * guards/assertions for THIS provider surface, not a copied provider file and
 * not shared-helper duplication; the only-shrinks rule still binds the corpus
 * going forward.
 * RECORDED CHANGE (2026-12-17, gap-ac483-available-commands-session-new-chunk-race):
 * re-pinned 107,745 → 107,843 (+98), measured on the merged tree (develop
 * `f8dcb17d1` merged in). The added lines are `agy-resident-acp.test.ts`'s
 * deterministic pre-adopt control-frame arms: the single-chunk transport arm
 * that coalesces `session/new`'s reply with the `available_commands_update`
 * into one `process.stdout.write`, and the host-scoped unambiguous-fallback arm
 * (own host only, ambiguous candidates dropped, adopted sessions still matched
 * exactly). They are new real-behaviour asserts for this provider surface — the
 * router's adopt-race regression guard — not a copy of another provider file
 * and not shared-helper duplication; the only-shrinks rule still binds the
 * corpus going forward.
 * RECORDED CHANGE (2026-12-17, merged corpus at the goal-branch landing):
 * re-pinned 107,745 → 107,850 (+105), measured on the merged tree.
 * `goal/GOAL-057` carried the discussion-lane acceptance additions (+105) and
 * was pinned at 103,702 on its own base; `develop` had reached 107,745. The two
 * additions are disjoint, so the merged corpus is develop's reading plus those
 * 105 lines. No provider behaviour is copied and the only-shrinks rule still
 * binds the corpus going forward.
 * RECORDED CHANGE (2026-12-18, gap-goal-merge-tmp-checkout-isolation):
 * re-pinned 107,850 → 107,854 (+4), measured on the merged tree after
 * `develop` landed the stable non-ephemeral fixture-root/HOME guards in
 * `session-synchronizer-exclusions.test.ts` (the goal-merge worktree lives
 * under /tmp, so pinning HOME to the checkout made the ephemeral filter drop
 * the fixture). These are real-behaviour guards for THIS provider surface, not
 * a copied provider file and not shared-helper duplication; the only-shrinks
 * rule still binds the corpus going forward.
 * RECORDED CHANGE (2026-12-20, merged union of the two re-pins above):
 * re-pinned 107,854 → 107,952 (+98), measured on the merged tree after
 * `git merge develop` (develop `6909697e0`). develop's reading was the
 * discussion-lane + goal-merge isolation guards (107,854); this branch's
 * addition is `agy-resident-acp.test.ts`'s deterministic single-chunk
 * pre-adopt control-frame arms (+98). The touched files are disjoint, so the
 * merged corpus is develop's reading plus this branch's delta. No provider
 * behaviour is copied and the only-shrinks rule still binds.
 */
const PROVIDER_TEST_LOC_BUDGET = 107_952;

const agyFixture: ProviderRuntimeContractFixture = {
  id: 'agy',
  cliName: 'agy',
  measuredVersion: MEASURED_AGY_VERSION,
  identity: {
    providerId: 'agy',
    shellDisplayName: 'Antigravity',
    resident: true,
    multiplexed: false,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['commands', ['listCommands']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
      ['fork', ['forkSession']],
    ],
    capabilities: {
      supportsTokenUsage: true,
      // AC-507's real 1.5.30 acceptance proved the app-owned private-store
      // branch (copied store, no ACP `session/fork`), so the user-visible fork
      // is advertised.
      supportsSessionForking: true,
    },
    // agy reads `~/.gemini/antigravity-cli`; the throwaway home must not hold it.
    forbiddenHomeEntry: '.gemini',
  },
  expected: {
    promptText: 'Say exactly FAKE_ACP_OK',
    replyIncludes: 'FAKE_ACP_OK',
    stopReason: 'end_turn',
    permissionPromptText: 'FAKE_AGY_PERMISSION',
    permissionOptionIds: ['allow', 'deny'],
    loadSession: true,
    deniedStopReason: 'end_turn',
  },
  createSandbox: (options = {}) => createFakeAgySandbox(options),
  run: (sandbox, args) => runFakeAgy(sandbox as Parameters<typeof runFakeAgy>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeAcpTransport(sandbox as Parameters<typeof spawnFakeAcpTransport>[0], {
      permissionDecision: decision,
    }),
  assertMeasuredVersion: (version) => {
    if (version.trim() !== MEASURED_AGY_VERSION) {
      throw new Error(
        `unexpected agy version ${JSON.stringify(version.trim())}: the contract was measured against `
          + `${MEASURED_AGY_VERSION}; re-measure the protocol before widening the version guard`,
      );
    }
  },
};

const codebuddyFixture: ProviderRuntimeContractFixture = {
  id: 'codebuddy',
  cliName: 'codebuddy',
  measuredVersion: MEASURED_CODEBUDDY_VERSION,
  identity: {
    providerId: 'codebuddy',
    shellDisplayName: 'CodeBuddy',
    resident: true,
    multiplexed: false,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['commands', ['listCommands']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
      ['fork', ['forkSession']],
    ],
    capabilities: {
      supportsCustomModels: false,
      supportsSessionForking: true,
    },
  },
  expected: {
    promptText: 'FAKE_CODEBUDDY_REPLAY Reply with only the word PLAIN',
    replyIncludes: 'PLAIN',
    stopReason: 'end_turn',
    permissionPromptText: 'Run exactly this bash command: echo SELF-EXEC',
    permissionOptionIds: ['allow_always', 'allow', 'reject'],
    loadSession: true,
    deniedStopReason: 'cancelled',
  },
  createSandbox: (options = {}) =>
    createFakeCodebuddySandbox({ ...options, authenticated: true }),
  run: (sandbox, args) => runFakeCodebuddy(sandbox as Parameters<typeof runFakeCodebuddy>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeCodebuddyAcp(sandbox as Parameters<typeof spawnFakeCodebuddyAcp>[0], {
      permissionDecision: decision === 'allow' ? 'allow' : 'reject',
    }),
  assertMeasuredVersion: assertMeasuredCodebuddyVersion,
};

const dshFixture: ProviderRuntimeContractFixture = {
  id: 'dsh',
  cliName: 'dsh',
  measuredVersion: MEASURED_DSH_VERSION,
  identity: {
    providerId: 'dsh',
    shellDisplayName: 'DeepSeek',
    resident: true,
    multiplexed: true,
    facets: [
      ['auth', ['getStatus']],
      ['models', ['getSupportedModels', 'getCurrentActiveModel']],
      ['mcp', ['listServers', 'listServersForScope']],
      ['skills', ['listSkills', 'addSkills', 'removeSkill']],
      ['sessions', ['normalizeMessage', 'fetchHistory']],
      ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
      ['shell', ['launchCommand']],
    ],
    capabilities: {
      supportsAbort: true,
      supportsEffort: true,
      supportsImages: false,
      supportsPermissionRequests: true,
    },
    // No measured title write-back and no branch path.
    absentFacets: ['fork', 'rename'],
    // dsh reads `~/.dsh`; the throwaway home must not hold it either.
    forbiddenHomeEntry: '.dsh',
  },
  expected: {
    promptText: 'hello from the M0 contract',
    replyIncludes: 'fake dsh reply',
    stopReason: 'end_turn',
    // dsh asks permission on every measured prompt; the same text is the trigger.
    permissionPromptText: 'hello from the M0 contract',
    permissionOptionIds: ['allow-once', 'reject-once'],
    // dsh advertises resume, not loadSession; the measured capability object
    // omits the key, so the contract pins that absence here.
    deniedStopReason: 'end_turn',
  },
  createSandbox: (options = {}) => createFakeDshSandbox(options),
  run: (sandbox, args) => runFakeDsh(sandbox as Parameters<typeof runFakeDsh>[0], args),
  spawnAcp: (sandbox, decision) =>
    spawnFakeDshAcp(sandbox as Parameters<typeof spawnFakeDshAcp>[0], {
      permissionDecision: decision === 'allow' ? 'allow-once' : 'reject-once',
    }),
  assertMeasuredVersion: assertMeasuredDshVersion,
};

const FIXTURES = [agyFixture, codebuddyFixture, dshFixture] as const;

defineProviderRuntimeContractSuite(FIXTURES);

test('negative control: dropping the version guard is reported as a version-guard violation', async () => {
  const broken: ProviderRuntimeContractFixture = {
    ...agyFixture,
    id: 'agy-broken',
    // A provider that accepts any version is exactly the contract violation the
    // version-guard leg exists to catch (a silent protocol drift).
    assertMeasuredVersion: () => {},
  };

  const violations = await evaluateProviderRuntimeContract(broken, ['version-guard']);
  // Both refusal arms fire: the drift version and the empty version.
  assert.equal(
    violations.length,
    2,
    `expected exactly two violations, got ${JSON.stringify(violations)}`,
  );
  assert.ok(violations.every((entry) => entry.leg === 'version-guard'));
  const details = violations.map((entry) => entry.detail).join(' | ');
  assert.match(details, /drifted version/);
  assert.match(details, /empty version/);

  // Restored: the real fixture is green on the same leg.
  const restored = await evaluateProviderRuntimeContract(agyFixture, ['version-guard']);
  assert.deepEqual(restored, []);
});

test('provider test LOC ratchet: the contracted corpus only shrinks', () => {
  // This file is excluded: editing the ratchet's own budget must not move the
  // reading it compares against (a self-referential budget can never be pinned).
  const measured = measureProviderTestLoc(TESTS_DIRECTORY, [fileURLToPath(import.meta.url)]);
  assert.ok(
    measured <= PROVIDER_TEST_LOC_BUDGET,
    `provider test LOC ${measured} exceeds the ${PROVIDER_TEST_LOC_BUDGET}-line budget; `
      + 'move shared behaviour into providerRuntimeContract.ts instead of copying a provider file',
  );
});

test('the suite really loops all three fixtures', () => {
  const ids = FIXTURES.map((fixture) => fixture.id).sort();
  assert.deepEqual(ids, ['agy', 'codebuddy', 'dsh']);
});

// Keep the sandbox type import meaningful for readers extending the fixture set.
export type { RuntimeContractSandbox };
