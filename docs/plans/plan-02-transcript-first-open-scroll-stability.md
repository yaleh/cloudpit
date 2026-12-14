# Plan 02: Transcript First-Open Scroll Stability

## Overview

Coordinate fresh attached-latest hydration, bounded older-page fill, row/layout settling, and the first bottom placement under one finite first-open viewport policy owner. The low-level `writeScrollTop` remains in `transcriptScrollController.ts`; `LazyMessageRow` remains the row-geometry owner; work segments stay collapsed; initial page size remains 20, older pages remain 50, and the existing eight-page cap is retained. The already-running `:3001` service is not touched during implementation or iterative acceptance. Every live browser iteration runs a fresh Cloudpit server and Vite client on distinct temporary loopback ports with an isolated HOME/database/config tree. Only after the temporary MCP-browser acceptance passes twice consecutively on the final implementation may the change be committed, synchronized to `author`/`develop`, built, safely restarted on `:3001`, and checked once more in a fresh MCP-browser page.

## Expected Change Surfaces

Production coordination is expected in `src/modules/chat-session/hooks/chatSessionLifecycleController.ts`, `src/modules/chat-session/hooks/chatSessionShortWindowFill.ts`, `src/modules/chat-session/scroll/transcriptScrollController.ts`, `src/modules/chat-session/scroll/transcriptFirstOpenSettle.ts`, and `src/modules/chat-session/store/sessionStore.ts` for the post-response ownership check. Tests are expected in `src/modules/chat-session/tests/chatSessionController.test.ts`, `src/modules/chat-session/tests/sessionStore.test.ts`, `src/modules/chat/tests/sessionStoreWindow.test.ts`, `src/modules/chat/tests/transcriptScrollOwnership.test.tsx`, and `e2e/transcript-follow.spec.ts`. Architecture updates are limited to `docs/architecture/04-message-store-and-lazy-loading.md` and `docs/architecture/05-scrolling.md`. These are candidate surfaces, not permission to change unrelated behavior; any discovered additional caller/test must be named and kept within the same ownership contract.

## Phases

### Phase 1: Pin the startup ownership contract with failing tests

#### Objectives

- Turn the observed repeated clamped writes and non-monotonic startup offsets into deterministic tests before changing production code.
- Keep separate readouts for requested setter values, applied/read-back positions, browser scroll events, geometry changes, and trusted inputs.

#### Stages

1. Extend the attached-latest controller fixture to record every `scrollTop` write, including no-op/clamped requests, call origin, pane/content dimensions, row layout states, history reads, and frame ordering from empty first commit through older-page fill and final settle.
2. Add red tests for zero repeated bottom assignments while `scrollHeight <= clientHeight`, no competing follow/settle placement during first-open ownership, one placement per committed geometry version, and no placement after the quiet window begins.
3. Add controls for ordinary first page already scrollable, history beginning, page cap, short window that remains short because older work stays collapsed, active restore, jump, user input before and during an older-page request, and session supersession.
4. Add a `SessionStore.fetchMore` response-race test in `src/modules/chat/tests/sessionStoreWindow.test.ts` and/or `src/modules/chat-session/tests/sessionStore.test.ts`: request an older page while `canRequest()` is true, flip ownership before the server response resolves, and prove the returned page is not committed/notified after the predicate becomes false. Add an attached-fill integration test proving its live viewport-ownership predicate is the one passed through `fetchMore.canRequest`.
5. Assert the current hydrated re-entry branch does not enter the fresh-open phase and restores the saved reading anchor unchanged.

#### Acceptance Criteria

- The focused test fails on the current implementation specifically because of duplicate/clamped requests or competing writers, not because a layout stub or fixture is missing.
- Positive controls prove the current desired ownership boundaries: restore/jump/user input win, older paging remains bounded, collapsed work segments remain collapsed, and a normal already-scrollable first page does not fetch history.

#### Dependencies

None. Do not edit production implementation until the red failures and their intended causes are verified.

### Phase 2: Implement one finite first-open policy owner

#### Objectives

- Start only on the lifecycle's fresh first-page branch, not on hydrated re-entry and not based on `scrollTop`.
- Make the opening coordinator the only policy deciding reads/placements while preserving the existing writer and geometry owners.

#### Stages

1. Introduce or extend a React-free coordination boundary next to the existing session lifecycle/fill code to represent first-page pending, geometry settling, older fill, prepend commit, final stable release, and cancellation. Resolve entry from `lastLoadedSessionKeyRef` plus slot `fetchedAt`; require attached latest, no pending restore, no jump, no input takeover, and no competing page request.
2. Pause/cede every competing automatic placement while this phase owns the pane: `transcriptFirstOpenSettle.ts`, transcript commit-follow in `transcriptScrollController.ts`, ResizeObserver-follow placement, and deferred bottom placement. Geometry observers remain active as reporters. Do not move or duplicate `writeScrollTop`.
3. Run older fill at 50 rows/page and maximum eight pages. After each page, wait for the commit and visible row-layout states to settle; a `mounted-pending-layout` row whose `checkVisibility({contentVisibilityAuto:true})` is true and whose geometry is stable at an intrinsic-fallback-equal height may be used as stable drawn geometry but is never fed to the height estimator. If a visible row remains CSS-skipped, wait and restart the geometry window on ResizeObserver/frame changes; if temporary placeholder overflow disappears after visible rows confirm layout, resume bounded fill when `hasMore` remains true. Stop at settled real overflow, history beginning, cap, cancellation, or an in-flight competing read.
4. Close the in-flight response race identified in `sessionStore.ts`: `fetchMore` must re-check its ownership predicate after each awaited history response and immediately before committing `serverMessages`. For the automatic attached fill, pass a live predicate that includes session activity/current identity and current viewport ownership; if takeover occurred, discard that response without slot mutation or notification and never arm an automatic prepend restore or bottom placement from it. Preserve the explicit Load Earlier path's active-owner behavior: an explicit page request may commit and restore its captured anchor while its operation remains owner, but a later input must cancel the armed automatic restore. Cover automatic-fill and explicit-control call paths separately.
5. During each accepted prepend, preserve the current latest-tail/bottom anchor with at most one deliberate placement per committed geometry version. Never repeatedly assign a clamped target while there is no scroll range. Release only when page/placement/restore/jump queues are idle, no visible row's subtree remains CSS-skipped according to `checkVisibility({contentVisibilityAuto:true})`, and pane scrollHeight/clientHeight plus content-column height are unchanged for three consecutive animation frames. A visible row may remain `mounted-pending-layout` only if the browser says its subtree is not skipped and its geometry remains stable; its height must not become a measured estimator sample until `LazyMessageRow` confirms it.
6. On trusted user input, restore, jump, inactive/superseded session, or rejected/failed read, cancel remaining automatic requests and placements immediately. After release, ordinary follow resumes under existing viewport intent. Preserve `overflow-anchor:auto` and existing `LazyMessageRow` measurement provenance.

#### Acceptance Criteria

- Phase 1 tests pass; first-open request and placement ledgers meet the contract with no repeated clamped writes.
- A settled scrollable result has bottom gap `<= 1px`; a history-start/page-cap terminal records its residual gap honestly and does not claim it filled the viewport. A pending row at an intrinsic-fallback-equal height is not a blocker when Chromium reports the subtree is visible; CSS-skipped visible rows remain unsettled and their later geometry change restarts the fill decision.
- User input, applied restore, jump, competing older request, and session supersession each prevent subsequent automatic read/placement; the target/read anchor is preserved within 2 CSS px. A deferred older-page response that resolves after ownership is lost is discarded before store mutation, notification, render, restore arming, or placement.
- No change to initial page size, older page size, cap, work-segment collapsed state, detached-window ownership, or row-measurement ownership.

#### Dependencies

Phase 1.

### Phase 3: Focused test and static validation

#### Objectives

- Verify controller/fill ownership and the unaffected restore, jump, row geometry, and detached-window contracts before spending time on a browser iteration.

#### Stages

1. Run `npm run test:client -- src/modules/chat-session/tests/chatSessionController.test.ts src/modules/chat/tests/transcriptScrollOwnership.test.tsx src/modules/chat/tests/sessionStoreWindow.test.ts src/modules/chat-session/tests/sessionStore.test.ts`.
2. Run the existing row geometry tests through the repository memory-cap wrapper: `npm run test:client -- src/modules/chat/tests/lazyMessageRow.test.tsx src/modules/chat/tests/contentHeightModel.test.ts`.
3. Run `npm run typecheck` and `npm run lint`.
4. Run `npx playwright test e2e/transcript-follow.spec.ts -g "first open geometry settle|row geometry measurement provenance|attached latest short viewport"` as a supporting deterministic real-route check.

#### Acceptance Criteria

- All listed commands exit 0 on the implementation tree.
- The e2e ledger shows page sizes/offsets, collapsed segment state, stable layout state, zero repeated clamped startup writes, release quiet-window behavior, and correct ownership controls.
- The store response-race suite proves an in-flight attached-fill page whose live viewport predicate becomes false is discarded before slot mutation/notify; an explicit Load Earlier request with its operation still active commits, widens the render window, and restores its anchor, while a subsequent trusted input prevents that pending restore from overriding the newer viewport position.

#### Dependencies

Phase 2. Do not begin temporary-service MCP acceptance if any focused test or static check fails.

### Phase 4: Start an isolated Cloudpit source instance on temporary ports

#### Objectives

- Exercise the current main-checkout client and server source as a real application while leaving the production `dist/`, `dist-server/`, and running `:3001` untouched.
- Keep every credential, transcript, database, config, and XDG path inside a quota-checked disposable run directory.

#### Stages

1. Call `resolveE2eDataDir()` from `scripts/e2e-data-dir-selection.mjs` with `QUAY_E2E_DATA_DIR` explicitly unset; fail unless the result has `explicit === false`, and record `dataDir`, `availableBytes`, `minFreeBytes`, and `source`. Under that selected run root, create a detached source worktree at the current candidate `HEAD`, symlink only the checkout's `node_modules`, and overlay only the task-owned changed paths (binary diff for tracked files plus explicit copies for task-owned new source/test files). The worktree must not contain `.env`; verify the overlay path list contains no unrelated `prototypes/`. Set `HOME`, `DATABASE_PATH`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, and all `XDG_*` roots beneath the run directory. Before server startup, seed the existing stable attached-latest JSONL fixture and project directory under the isolated HOME.
2. Allocate two distinct loopback ports using the repository's `listen(0)`-based e2e port-pair pattern (`playwright.config.ts`); assert both differ from 3001 and verify the actual listeners after start. Start the source worktree server via `npm run server:dev` with `HOST=127.0.0.1`, `SERVER_PORT=<server-port>`, isolated environment paths, and `CLAUDE_SESSION_SCOPE_SWEEP=off`. Start its source client via `npm run client -- --strictPort --host 127.0.0.1` with `VITE_PORT=<client-port>` and `SERVER_PORT=<server-port>` so Vite refuses fallback and its API/WebSocket proxy points only at this run's server.
3. Record source identity as the base `git rev-parse HEAD`, SHA-256 of `git diff --binary HEAD -- <sorted touched tracked paths>`, and a path-sorted manifest of every task-owned untracked source/test file with its SHA-256; hash that manifest too and compare it with the overlay in the detached worktree. State explicitly that this phase serves Vite-transformed source, not `dist/`; the production build is a separate final gate after commit.
4. Complete isolated account setup through the temporary server's own registration route, let its synchronizer index the already-seeded synthetic transcript, then mint a short-lived browser credential from only the isolated database. Open a fresh Chrome DevTools MCP page at `http://127.0.0.1:<client-port>/`; pass instrumentation through `navigate_page.initScript` before first application script. Instrument the native `scrollTop` setter to record requested value, applied read-back, and stack; record trusted inputs, scroll events, per-frame geometry/row states, ResizeObserver transitions, and request/response metadata. Read back the page ledger with `evaluate_script` and save sanitized evidence under the run directory. Do not use the shared real-account profile token, production DB, live session, or real user transcript.
5. Confirm both kernel listeners belong to this run's processes, browser asset/API requests use only the temporary origins, and no application request reaches `:3001`. Capture console errors and failed requests; classify external-only failures separately from app-resource or message-history failures.

#### Acceptance Criteria

- The run directory passes the quota-aware selector with `explicit === false`; recorded available-byte/minimum/source readings are non-null, all server/database/config/XDG paths are demonstrably under it, and both loopback ports are distinct from `:3001` and healthy before browser navigation.
- Client and server run the current source checkout; source revision and exact source diff digest are recorded for every iteration. The production checkout's `dist/`/`dist-server/` and running `:3001` content remain untouched throughout Phases 1–5.
- The browser loads the temporary Vite client and isolated seeded session; all auth credentials are created and derived from that isolated database only. Per-write ledger contains requested and applied setter values with call stacks, not just periodic offsets.
- Browser network evidence shows no application request was routed to `:3001`.
- No startup/restart/stop command is issued against `cloudpit-server.service` or port `3001` during Phases 1–5.

#### Dependencies

Phase 3.

### Phase 5: Iterate actual MCP-browser evidence until the startup path converges

#### Objectives

- Use the real MCP browser as the release authority for blank flash, final bottom placement, and absence of repeated startup movement.
- Attribute each offset transition rather than judging by screenshots alone.

#### Stages

1. On each fresh temporary instance, open the seeded attached-latest fixture from a clean page. Capture per-frame pane/content geometry, visible row anchor/layout/height, all requested and applied `scrollTop` values with stacks, scroll events, trusted input, resize transitions, every history request and returned boundary, fill state, final bottom gap, and console/network ledger.
2. Exercise a short fresh page with older history; a first page already tall enough; a true history start; an eight-page/collapsed-work cap; PageUp or wheel takeover before the first fill decision and while a page request is in flight; applied restore; jump; and session supersession.
3. Require the normal short-page positive case to reach a settled scrollable pane with the latest-tail anchor and gap `<= 1px`, unchanged `overflow-anchor:auto`, no expanded work segments, and no `scrollTop` writes during a two-second interval with unchanged transcript version and no user input. If actual transcript growth occurs, restart that quiet interval after its geometry settles.
4. For temporary overflow caused by pending placeholders, verify that layout confirmation can remove that overflow and that bounded fill resumes if older history remains. For each takeover, verify no later automatic page request or placement occurs.
5. When a ledger or visual result fails, preserve the failing readings, adjust one scoped implementation/test change, rerun Phases 1–3, rebuild only the temporary instance, and repeat the same MCP-browser scenario. Do not use fixed sleeps or a live active transcript as substitute for the seeded fixture.
6. On the final implementation, run two consecutive fresh isolated source-service/browser instances. Each must independently pass the same release assertions and record source HEAD plus tracked-diff and untracked-manifest digests, Vite entry/module URLs, requests, geometry, row/segment state, input/write ledger, console/network results, and final gap. These are explicitly Vite-source acceptance runs, not production-bundle runs; Phase 8 performs the production-bundle verification after build and deployment.
7. In `finally`, remove the temporary credential from the MCP page, navigate it to `about:blank`, close the page, and stop only the temporary server/client processes belonging to this run. Verify no temporary listener or credential remains.

#### Acceptance Criteria

- The opening never presents an empty settled pane: the loading state remains until the first page is ready, and startup placement does not repeatedly request a clamped bottom.
- Final normal attached-latest open reaches the latest tail with gap `<= 1px`; app placement ledger is quiet for 2 seconds after stable geometry, unless a transcript/input change restarts the observation window.
- Trusted user takeover, restore, and jump win immediately; no later automatic older-page read or bottom placement occurs and the reading anchor stays within 2 CSS px.
- Two consecutive fresh MCP-browser instances on the final Vite-served source snapshot pass all positive and negative controls with identical expected ownership behavior; each record names the same source HEAD and exact diff/untracked manifest digests. Playwright-only success does not satisfy this gate. Production bundle behavior is checked separately in Phase 8.
- The pane retains `overflow-anchor:auto`; row pending/confirmed geometry remains separate from viewport placement; work segments remain collapsed.

#### Dependencies

Phase 4. Any failure blocks documentation finalization and release; return to Phase 2/3 as needed.

### Phase 6: Update architecture documentation to match the verified implementation

#### Objectives

- Remove stale ownership descriptions and document the contract that passed the MCP-browser release gate.

#### Stages

1. Update `docs/architecture/05-scrolling.md` to describe the current scroll controller, sole low-level writer, placement paths, fresh-open ownership/cancellation, release conditions, and ordinary follow after release.
2. Update `docs/architecture/04-message-store-and-lazy-loading.md` to document the unchanged 20-row first page, bounded older fill, collapsed-work-segment behavior, actual starting/stop conditions, and separation from detached newer fill and row geometry.

#### Acceptance Criteria

- Both docs name only real current paths/symbols and match the final implementation and MCP evidence; no obsolete multi-writer or `useChatSessionState` descriptions remain in the updated sections.
- Focused documentation/architecture checks pass.

#### Dependencies

Phase 5. Do not document a behavior that did not pass on the final temporary build.

### Phase 7: Final release gates, commit, and synchronize `author`/`develop`

#### Objectives

- Land only the reviewed implementation, tests, architecture docs, and proposal/plan artifacts; keep pre-existing `prototypes/` untouched.

#### Stages

1. Run the applicable scoped gate, full tests required by repository config, architecture ratchet, lint, and typecheck. Verify all tests target the final source tree and all paths changed are in scope. Production build happens only in Phase 8 after commit and branch synchronization, so the live checkout's served `dist/` is not updated early.
2. Confirm two final MCP-browser acceptance fingerprints correspond to the exact source revision being committed; if source changes after the two passes, repeat the relevant MCP passes.
3. Commit only the task's reviewed paths. Merge the current `develop` tip into `author`, resolve only actual conflict blocks while preserving both sides' independent additions, rerun required validations, and verify `develop` is an ancestor of `author` at the final sync point. Then fast-forward/synchronize `develop` to the reviewed `author` commit using the repository's established non-destructive branch procedure.
4. From the committed, synchronized revision, rerun the isolated temporary-port MCP-browser acceptance twice consecutively, using the exact committed source SHA and final diff-empty tree. If either run fails, fix the implementation, repeat the applicable TDD stages, recommit, resynchronize, and repeat both final MCP runs before Phase 8.

#### Acceptance Criteria

- All required release gates pass and commit contains only declared task changes; `?? prototypes/` remains untouched.
- After synchronization, the committed source tree is clean for all task paths and has two fresh temporary-port MCP-browser passes tied to the exact commit SHA; any code change after those passes resets this condition.
- `develop` and `author` both resolve to the verified commit (or `develop` is fast-forwarded to it), and `git merge-base --is-ancestor develop author` succeeds after the final branch update.
- No `:3001` restart occurs before this phase completes.

#### Dependencies

Phases 1–6.

### Phase 8: Build, safely restart `:3001`, and verify the running service

#### Objectives

- Publish the accepted source revision to the running Cloudpit service only after temporary MCP-browser acceptance and branch synchronization.

#### Stages

1. From the synchronized final source, run full `npm run build`; require `scripts/build-skew-check.mjs --root .` to report `SAME`, and verify both client and server build-info refer to the final synchronized source revision containing this implementation.
2. Run `scripts/restart-server-detached.sh --dry-run`. Check the running-session registry, warn that restarting the Cloudpit service interrupts its child sessions, then run the detached safe restart with a short delay. Do not use `systemctl restart` from this hosted session's cgroup.
3. Verify new MainPID, `ActiveState=active`, `/health` 200, `/build-info.json` source SHA, served HTML entry bundle URL and the attached-first-open implementation markers in the bundle. Record any helper verdict mismatch separately from the actual health/build evidence.
4. Use a fresh MCP-browser page and an isolated/synthetic read-only scenario on `:3001` only after service restart; verify the exact deployed bundle and key first-open geometry/placement behavior without creating or sending a user transcript message. Clear any short-lived credential and close the page.

#### Acceptance Criteria

- The live `/build-info.json`, health payload/build marker, entry HTML bundle and checked bundle contents all identify the synchronized build containing the verified fix.
- The service is active/healthy after restart; a fresh browser navigates to the new bundle and confirms the visible blank/offset regression is absent on the controlled scenario.
- If a safe restart refusal or live browser failure occurs, do not claim release; preserve the previous service state where possible and report the precise blocker.

#### Dependencies

Phase 7. This is the only phase permitted to restart port `3001`.
