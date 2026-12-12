# Adding a Coding Agent

This guide describes the end-to-end path for adding another coding agent to Cloudpit. It is intended for future integrations; verify each path and contract against the current source tree before implementation because provider capabilities and upstream protocols evolve.

## First Decide: New Agent or New Model Endpoint?

These are different changes:

| Request | Correct extension point |
| --- | --- |
| Add a coding agent with its own sessions, tools, runtime, or transcript format | Add a selectable `LLMProvider`, provider adapter, lifecycle/session integration, UI descriptor, and tests |
| Add a model vendor, URL, or credential to an already supported agent | Extend that agent's model-provider/profile settings and launch configuration; do not register a second coding agent |

Codex's upstream model-provider registry is separate from the app's coding-agent provider registry. agy's service profiles likewise configure the existing agy runtime; they do not create another assistant. A new agent must own a distinct runtime/session contract.

## 1. Investigate the Protocol and Capabilities

Before coding, inventory the upstream product and measure the behaviors the app needs:

- Installation and version discovery; executable selection and supported invocation modes.
- Authentication methods, credential storage, child-process environment, and account/profile selection.
- Transport and framing: SDK callbacks, ACP over stdio, JSON-RPC, stream-json, HTTP, or another protocol.
- Prompt/turn lifecycle, streaming deltas, final result, usage, errors, retries, cancellation, and process exit behavior.
- Tool calls, tool results, permission requests, approvals/denials, and unattended behavior.
- Model catalog, model selection/update semantics, permission modes, and other runtime configuration.
- Session creation, native session ID, resume/load/fork, working-directory binding, and cleanup semantics.
- Cross-session delivery as a separate contract: delivery address, scope, busy-message queuing, idle wake-up, acknowledgement, and whether the queue is observable or cancellable.
- Transcript layout, history pagination, title/metadata sources, and session discovery/synchronization.
- Attachments, MCP servers, skills, shell, rename, fork, and other product features the agent can actually support.

Record each conclusion as **measured**, **inferred**, or **not evaluated**, including the upstream version and the command or test that produced it. Do not advertise an upstream capability merely because a handshake lists it. For example, the agy measured contract and fixtures are documented in [agy-provider-integration.md](proposals/agy-provider-integration.md); its status table distinguishes CLI behavior from behavior shipped by the app.

Prefer a native protocol or SDK where it provides the required lifecycle and event stream. Use a headless/print mode only when its process/session semantics fit the app. Do not run a second process against the same conversation just to bridge a missing resident feature unless ownership and consistency are explicitly designed and tested.

## 2. Extend the Backend Provider Contract

The selectable provider IDs are a closed TypeScript union, not a runtime plugin directory. Add the new ID to the shared provider type (currently `server/shared/types/provider-message.ts`) and update exhaustive maps and provider-specific schemas.

Implement a provider wrapper using the `IProvider` facet contract in `server/shared/types/interfaces.ts`. The common contract separates concerns such as:

- Runtime execution and streaming.
- Model catalog and model selection.
- Authentication and provider settings.
- MCP server and skill support.
- Session history, transcript reads, synchronization, and metadata.
- Optional capabilities such as shell, token usage, rename, fork, commands, or host-driver ownership.

Implement only the facets needed for the measured product surface. Unsupported features should be represented as unsupported rather than emulated by misleading no-op implementations. Keep protocol-specific translation inside the provider-owned adapter; shared runtime code should consume normalized app types, not upstream wire types.

## 3. Register the Provider and Build Its Native Adapter

Register the provider ID in `server/modules/providers/provider.registry.ts`, following the existing concrete provider layout under `server/modules/providers/list/`. The adapter should own:

1. Process/SDK creation, executable/version checks, environment construction, and teardown.
2. Protocol framing and request/response correlation.
3. Translation from native events into the app's normalized assistant text, thought, tool-call, tool-result, permission, usage, error, and completion frames.
4. Backpressure, partial messages, malformed frames, cancellation races, and abrupt process exit behavior.
5. Protocol-specific model/mode/catalog updates and permission outcomes.

Reuse shared dispatch and host abstractions where their contracts fit, but do not force provider-specific semantics into a generic adapter. Keep secrets out of command-line arguments, logs, serialized frames, and session rows. For long-running resident processes, record process ownership and make shutdown/reap behavior explicit.

## 4. Declare Capabilities and Wire Session Lifecycle

Add a provider row to the backend capability matrix (currently `server/modules/providers/services/provider-capabilities.service.ts`) and define conservative defaults. Capability declarations must describe shipped, tested behavior, not merely upstream claims.

Decide whether the agent supports `per-run`, `resident`, or both. Then wire the declared mode through session creation, runtime dispatch, host start/bind/connection, abort/cancel, close, restore, and cleanup. The provider runtime service dispatches through the resident driver or the shared per-run path; a `resident` capability without a working resident driver is incomplete.

Model lifecycle details explicitly:

- Which process owns the conversation and whether one process may own multiple sessions.
- Whether new turns use a live connection, a resume/load request, or a new process.
- What happens after timeout, abort, host crash, session close, and server restart.
- Whether permissions can be requested interactively and what happens in unattended mode.
- Whether the app can safely recover a session when a profile, model, or credential is no longer available.

A persisted selection is not an applied selection. A resident process can outlive the page that opened it, so the provider must apply the session's model and permission mode through its own native verbs (or launch configuration) at `session/new`/`session/load` and reconcile them before each turn. Writing the session row, or showing the value in the composer, proves nothing about the running process. The capability row's default permission mode must describe the resident posture the shipped runtime actually uses; a picker that offers modes the launch path overrides or never sends is worse than a smaller, honest picker. See the measured CodeBuddy row/UI versus native `mode=default`/`no explicit model (auto)` mismatch (`codebuddy-resident-apply-selection`) and the agy UI `Default Mode` versus fixed `--dangerously-skip-permissions` mismatch (`agy-permission-mode-effective`).

## 5. Persist Native Session Identity and Restore Configuration

Keep the app's stable session ID separate from the provider's native session/conversation ID. Persist enough data to resume deterministically, including provider ID, native ID, lifecycle mode, model/profile binding, permission mode, and any other provider-owned launch selection. Extend the database schema, migrations, repositories, and session create/read/write paths where needed.

Do not call a native resume/load ID an address unless another execution context can actually deliver a message through it. Keep three identities distinct:

- the app session ID, which identifies Cloudpit's row;
- the provider session/thread/conversation ID, which may only support history lookup or resume;
- a delivery address, which is accepted by a measured cross-session send primitive.

The last one may be process-scoped (Claude's live peer name), conversation-scoped, or team-scoped. CodeBuddy 2.190.0 demonstrates why the distinction matters: a second ACP process can `session/load` the same native session, but ordinary ACP exposes no message-queue RPC and a concurrent second `session/prompt` is not queued. Its Agent Teams mailbox does queue messages for a busy teammate and wakes an idle teammate, but that address is a temporary `teamName/memberName`, not the native session ID and not an arbitrary top-level-session address.

User-facing copy controls should therefore consume one backend-owned address object rather than derive meaning from `provider_session_id`. The top resident panel and sidebar menu should use the same **Copy address** label and copy the same value. If no measured delivery address exists, omit or disable that action. Keep provider/app/native IDs out of ordinary menus and expose their complete, labelled list in diagnostics, where resume and support workflows can use them without implying message delivery.

On restore, resolve the same provider and reconstruct its launch configuration before loading the native conversation. Fail closed with a readable error if the required provider/profile is missing or the provider rejects the load. Do not clear a native ID and silently create a new session: that converts a failed restore into apparent success while losing continuity.

Add tests for new-session allocation, native ID mapping, restart/restore, mismatched profile/configuration, missing configuration, and legacy rows requiring migration. Keep migrations safe for existing user data.

## 6. Implement History Parsing and Session Synchronization

Treat live event forwarding and persisted history as separate integrations. Implement the provider's session facet to normalize history rows, while its synchronizer indexes provider artifacts into the app's session list. Cover:

- Native transcript formats and version variation.
- User, assistant, thought, tool-call, tool-result, permission, error, cancellation, and cross-session/system rows.
- Pagination, ordering, duplicate suppression, partial writes, and incremental refresh.
- Terminal state for every row: a tool call without a result after reject, cancel, timeout, turn end, or process exit is an orphan, not a running tool. Close it with a normalized error result or a `turnInterrupted` reading that the client consumes; never let an unpaired `tool_use` render as Running forever.
- Session title, timestamps, working directory, and usage metadata.
- Unavailable/corrupt artifacts and sessions that exist upstream but not in the app database.

Use sanitized, version-identified fixtures captured from real provider behavior. Never assume that two agents' JSONL files have the same schema or that the app session ID equals the provider conversation ID.

## 7. Add Models, Authentication, and Security Boundaries

Implement the agent's model catalog and selection path independently of the coding-agent identity. Determine whether the catalog is static, fetched at startup, fetched per profile, or supplied by the upstream process. Ensure selection is consistent across:

- The app session row and persisted provider/profile binding.
- The frontend's selected model and settings state.
- The runtime's launch arguments/environment/configuration.
- The provider's native model-selection operation, if it has one.
- The actual model reported by the resulting turn/transcript.

Model selection has a second, often-missed consumer: command attribution. `/cost`, `/models`, and the accounting notes must resolve the session's real provider ID. A command-layer fallback that rewrites an unknown provider to Claude makes an agy `v4.1flash` session show Anthropic's cache note and Claude's model catalog; treat an unknown provider as unsupported rather than silently attributing it to a different product (`agy-command-provider-attribution`).

Token usage needs two independent readings and three distinguishable states. The live stream (`usage_update` or equivalent) feeds the composer's current-context budget; the historical reader feeds `/token-usage` and `/cost`. "The source did not report a quantity" (absent), "the source reported zero" (a real zero), and "this provider does not collect usage" (unsupported) are different answers. Drop leading all-zero live frames rather than showing a zero budget, skip all-zero historical steps so an interrupted turn cannot reset the counter, and resolve the context window per model/route rather than hard-coding one value. Advertise `supportsTokenUsage: true` only when the historical facet actually returns a reading (`codebuddy-live-token-budget-and-usage`, `agy-historical-token-usage`).

Define profile and custom-endpoint support only if they work through the app's real runtime path. Store credentials using existing write-only secret settings; inject them into child-process environment or a documented secure SDK channel. Never place secrets in argv, URLs, logs, MCP payloads, transcript fixtures, or persisted session fields. Test redaction and secret non-readback as well as successful authentication.

## 8. Integrate Frontend Selection, Settings, and Localization

Update all frontend source-of-truth registries and provider-specific configuration surfaces. Current entry points include `src/shared/constants.ts` (provider ordering/descriptors), `src/shared/ui/logos/providerLogos.ts`, chat provider state, selected-provider preference validation, provider login/settings views, and locale files.

Add the provider descriptor, display name, logo, model/permission fallback behavior, and localized labels/settings copy. Add provider settings UI only for capabilities the backend actually implements. Keep per-provider policy in descriptors or capability data rather than adding scattered provider-name branches to shared components. Verify first paint and fallback behavior before the capability/model APIs load, not only the fully hydrated state.

`supportsMessageEditing` is a rewind contract, not a button toggle. Turning it on requires all of: a stable user-message anchor in normalized history, a provider-side `resolveEditAnchor`, a measured rewind transport, and proof that the old turns are gone from the transcript the next `session/load` reads. A hidden CLI flag or a control request that answers success is not enough; verify the on-disk truncation, the resident-host close/reopen, and the post-reload history. If only an append-only fallback is available, label it as such and keep the true-edit capability false (`codebuddy-edit-resend-rewind`).

Three surfaces that look similar are not interchangeable: provider slash commands (ACP `available_commands_update` or equivalent, surfaced through `IProviderCommands`), disk skills (workspace/user/plugin/builtin roots, with enablement and namespacing), and MCP tools (model-invoked; not user slash commands). MCP prompts, if supported, are a fourth and separate channel. Do not add MCP tools to the slash menu to make the menu look fuller. Images are another capability that must be delivered, not just declared: `supportsImages: true` is false advertising until the prompt actually carries image blocks and the image-tool permission path is handled (`codebuddy-commands-facet`, `codebuddy-image-prompt-blocks`, `codebuddy-skills-plugin-roots-and-mcp-scopes`).

## 9. Add Cross-Module Tests and Update Ratchets

Test the adapter and also every cross-cutting consumer of the closed provider set. At minimum, inspect and update as applicable:

- Provider type-union and exhaustive-record tests.
- Provider registry/runtime dispatch and provider-list tests.
- Session creation, selection, restore, migration, and native-ID mapping tests.
- Delivery-address tests: address provenance/scope, exact target resolution, busy-message ordering, idle wake-up, and a negative arm proving that a resume-only native ID is not published as an address.
- Model catalog, custom model/provider settings, auth, and secret-redaction tests.
- MCP/skills capability behavior and unsupported-scope behavior.
- Frontend descriptors, logos, settings, login, selected-provider fallback, and locale key-set tests.
- Transcript parsing/synchronization and history pagination tests.
- Permission, cancellation, process-exit, shutdown, and resident restore tests.
- Selection application tests: stored model/permission mode → native `set_model`/`set_mode` (or launch equivalent) before the first prompt, with a fallback/error arm for an unadvertised model.
- Terminal-row tests: reject, abort, timeout, and process exit each close every open tool call; history reads expose the same terminal state after reload.
- Edit/rewind tests: anchor found/not-found, rewind transport success/failure, on-disk truncation, resident close/reopen, and post-reload history.
- Usage tests: live frame vocabulary, absent-vs-zero-vs-unsupported, per-model/route context window, and command-layer provider attribution.

Adding a provider commonly changes test pins that are not import-related to the implementation: provider-union source pins, fixed provider-list expectations, model-catalog sections, global MCP-adder expectations, locale key-set digests, and architecture/directory/file-size ratchets. Inspect the current tests and baselines rather than blindly copying an older provider's list. If a ratchet requires a recorded change, document the measured old/new value and reason; do not weaken the invariant to make the new provider pass. Add every affected test/baseline file to the task's Touches before running scoped gates.

Representative focused tests include `server/modules/providers/tests/provider-runtime.service.test.ts`, `server/modules/providers/tests/session-creation-selection.test.ts`, provider-specific contract/session tests, frontend provider descriptor/model tests, and `server/shared/tests/architecture-ratchet.test.ts`. Run focused tests first, then the project's typecheck, lint, scoped gate, and broader suite required for the change.

## 10. Validate the Real App in an Isolated Instance

Unit tests and protocol fakes are necessary but not sufficient. Use an isolated data root, isolated auth/configuration, and non-production ports to launch the actual backend and frontend. Exercise a representative user flow:

1. Configure/authenticate the new provider.
2. Create a session and verify the persisted app/native IDs and selected lifecycle/model.
3. Send a real turn; exercise at least one tool call and its permission/result path when supported.
4. Verify streaming, final response, errors, cancellation/close, and process cleanup.
5. Reload/restore the same session and verify history and the next turn.
6. Verify settings/model/profile state survives reload and matches the provider's actual selected model.
7. Capture UI evidence and confirm API/transcript/database readings agree.
8. Reject a permission and abort/time out a turn: each open tool row must become a visible terminal row, and a page reload must preserve that state rather than resurrect Running.
9. If editing is advertised, edit a previous user message and resend; verify the old turns disappear, the resident host reopens, and a reload still reads the truncated history.
10. If usage/commands/skills/MCP are advertised, exercise each surface against the live runtime: the token chip and `/cost` show the real provider/number, the slash menu shows provider-advertised commands and enabled skills, and MCP tools remain model-invoked rather than slash commands.
11. If an address is advertised, use it from a second execution context. Send once while the target is busy and once while it is idle; verify ordering, wake-up, acknowledgement, and the exact address shown by both copy surfaces. A successful `session/load` or resume is not this test.

Do not restart or modify the production service for isolated acceptance. Before relying on a running artifact, compare its build identity to the source revision under test. If the feature changes UI behavior, drive the actual page in a real browser and inspect the screenshots; a server starting without a successful user interaction is not end-to-end validation.

## 11. Cross-Cutting Contracts That Fakes Miss

These are not protocol details. They are the contracts that tend to pass a fake-only test while failing the real app, measured across the CodeBuddy and agy integrations. Use them as a review checklist for any new agent.

| Failure mode | What to verify | Measured example / task |
| --- | --- | --- |
| Stored selection never reaches the runtime | Persisted model and permission mode produce the native `set_model`/`set_mode` (or launch equivalent) before the first prompt; the live mode is readable and shown. | CodeBuddy row/UI `bypassPermissions` + `hy4std`, native log `mode=default` + `no explicit model (auto)` — `codebuddy-resident-apply-selection`; agy UI `Default Mode` vs fixed `--dangerously-skip-permissions` — `agy-permission-mode-effective`. |
| Orphaned tool rows | Reject, abort, timeout, turn end, and process exit each close every open tool call in both the live stream and a reloaded history. | CodeBuddy reject left a Bash row Running for 469s — `codebuddy-reject-settles-tool-row`; agy has the same structural gap — `agy-interrupted-tool-row`. |
| Edit/rewind advertised without truncation | A previous user message can be edited and resent; the old turns are gone from the transcript the next `session/load` reads; the resident host reopens; reload keeps the truncation. | `codebuddy-edit-resend-rewind`; hidden CLI flags/control responses alone are not evidence. |
| Usage treated as one number | Live context budget and historical session spend are separate; absent, zero, and unsupported are distinct; the context window is per model/route. | `codebuddy-live-token-budget-and-usage`, `agy-historical-token-usage`, `agy-command-provider-attribution`. |
| Slash commands, skills, and MCP tools conflated | ACP/agent commands mount through the commands facet; skills come from the measured disk roots/enablement; MCP tools stay model-invoked. | `codebuddy-commands-facet`, `codebuddy-skills-plugin-roots-and-mcp-scopes`; the earlier agy slash-menu task. |
| Image capability declared but not delivered | The prompt actually carries image content blocks; the image-tool permission path is handled; omitted images are not silently dropped. | `codebuddy-image-prompt-blocks`. |
| Restore window crowded by ephemeral sessions | The resident-restore candidate selection prefers real projects over `/tmp`/test sessions while the launch ceiling stays bounded. | `resident-restore-window-priority`. |
| Route-dependent catalog served as one static list | Static fallbacks are route/profile-aware, or fail closed with a visible catalog-unavailable state; no unverified model ID reaches `set_model`. | `agy-route-aware-model-fallback`. |
| Timeout/cancel race | After a timeout or cancel, the next prompt waits for the agent to finish cancelling (or retries the known "cancelling" error once) instead of failing immediately. | `agy-cancel-timeout-serialization`. |
| Capability row describes the protocol, not the shipped path | Every `true` is reachable through the runtime the app actually launches; a field no client reads is still a promise and must not be stale. | agy `supportsTokenUsage`/`addressable` versus the implemented live usage/address work; CodeBuddy `supportsImages` before image delivery. |
| Resume ID presented as a delivery address | A second context sends through the copied value; busy delivery and idle wake are measured; scope and lifetime are explicit. | CodeBuddy 2.190.0 can load/resume by native ID, while only its Agent Teams `teamName/memberName` mailbox has measured queue/wake behavior. |

Minimum evidence for each contract:

- A native verb/log/transcript reading, not only a UI state or a fake's answer.
- A before/after disk or binding reading when the contract mutates history.
- A reload or second process that reads the same result.
- A failure arm that proves the app does not silently append, fabricate a zero, or advertise the capability.
- A real isolated app/browser flow; fakes prove the translation, not the integration.

## Completion Checklist

- [ ] The integration is a genuinely new agent, not a model endpoint for an existing provider.
- [ ] Protocol and lifecycle claims are measured or explicitly marked unverified.
- [ ] Provider ID, facets, registry, runtime dispatch, capability row, and UI descriptor agree.
- [ ] App/native session identity, restore configuration, history, and synchronization work.
- [ ] Resume IDs and delivery addresses are modelled separately; ordinary copy surfaces expose only a measured delivery address, while complete IDs remain available in diagnostics.
- [ ] Stored model and permission mode are applied by the native runtime (not only persisted/displayed), and the live mode/model are readable.
- [ ] Reject, abort, timeout, turn end, and process exit all close open tool rows in both live and reloaded history.
- [ ] If editing is advertised, user anchors, rewind transport, on-disk truncation, resident reopen, and post-reload history all have real evidence.
- [ ] Usage, commands, skills, MCP, and images each have a real runtime reading; absent, zero, and unsupported are not conflated.
- [ ] The resident-restore window prefers real projects over ephemeral test sessions while keeping its launch ceiling bounded.
- [ ] Static model fallbacks are route/profile-aware, or fail closed without handing unverified IDs to the runtime.
- [ ] Credentials and user data stay within documented security boundaries.
- [ ] Cross-module tests, ratchets, typecheck, lint, and required suites pass.
- [ ] A real isolated app/browser flow succeeds without touching production.
- [ ] Unsupported behavior fails clearly and is not advertised as supported.
