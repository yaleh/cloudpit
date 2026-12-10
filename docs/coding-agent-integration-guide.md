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

## 5. Persist Native Session Identity and Restore Configuration

Keep the app's stable session ID separate from the provider's native session/conversation ID. Persist enough data to resume deterministically, including provider ID, native ID, lifecycle mode, model/profile binding, permission mode, and any other provider-owned launch selection. Extend the database schema, migrations, repositories, and session create/read/write paths where needed.

On restore, resolve the same provider and reconstruct its launch configuration before loading the native conversation. Fail closed with a readable error if the required provider/profile is missing or the provider rejects the load. Do not clear a native ID and silently create a new session: that converts a failed restore into apparent success while losing continuity.

Add tests for new-session allocation, native ID mapping, restart/restore, mismatched profile/configuration, missing configuration, and legacy rows requiring migration. Keep migrations safe for existing user data.

## 6. Implement History Parsing and Session Synchronization

Treat live event forwarding and persisted history as separate integrations. Implement the provider's session facet to normalize history rows, while its synchronizer indexes provider artifacts into the app's session list. Cover:

- Native transcript formats and version variation.
- User, assistant, thought, tool-call, tool-result, permission, error, cancellation, and cross-session/system rows.
- Pagination, ordering, duplicate suppression, partial writes, and incremental refresh.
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

Define profile and custom-endpoint support only if they work through the app's real runtime path. Store credentials using existing write-only secret settings; inject them into child-process environment or a documented secure SDK channel. Never place secrets in argv, URLs, logs, MCP payloads, transcript fixtures, or persisted session fields. Test redaction and secret non-readback as well as successful authentication.

## 8. Integrate Frontend Selection, Settings, and Localization

Update all frontend source-of-truth registries and provider-specific configuration surfaces. Current entry points include `src/shared/constants.ts` (provider ordering/descriptors), `src/shared/ui/logos/providerLogos.ts`, chat provider state, selected-provider preference validation, provider login/settings views, and locale files.

Add the provider descriptor, display name, logo, model/permission fallback behavior, and localized labels/settings copy. Add provider settings UI only for capabilities the backend actually implements. Keep per-provider policy in descriptors or capability data rather than adding scattered provider-name branches to shared components. Verify first paint and fallback behavior before the capability/model APIs load, not only the fully hydrated state.

## 9. Add Cross-Module Tests and Update Ratchets

Test the adapter and also every cross-cutting consumer of the closed provider set. At minimum, inspect and update as applicable:

- Provider type-union and exhaustive-record tests.
- Provider registry/runtime dispatch and provider-list tests.
- Session creation, selection, restore, migration, and native-ID mapping tests.
- Model catalog, custom model/provider settings, auth, and secret-redaction tests.
- MCP/skills capability behavior and unsupported-scope behavior.
- Frontend descriptors, logos, settings, login, selected-provider fallback, and locale key-set tests.
- Transcript parsing/synchronization and history pagination tests.
- Permission, cancellation, process-exit, shutdown, and resident restore tests.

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

Do not restart or modify the production service for isolated acceptance. Before relying on a running artifact, compare its build identity to the source revision under test. If the feature changes UI behavior, drive the actual page in a real browser and inspect the screenshots; a server starting without a successful user interaction is not end-to-end validation.

## Completion Checklist

- [ ] The integration is a genuinely new agent, not a model endpoint for an existing provider.
- [ ] Protocol and lifecycle claims are measured or explicitly marked unverified.
- [ ] Provider ID, facets, registry, runtime dispatch, capability row, and UI descriptor agree.
- [ ] App/native session identity, restore configuration, history, and synchronization work.
- [ ] Credentials and user data stay within documented security boundaries.
- [ ] Cross-module tests, ratchets, typecheck, lint, and required suites pass.
- [ ] A real isolated app/browser flow succeeds without touching production.
- [ ] Unsupported behavior fails clearly and is not advertised as supported.
