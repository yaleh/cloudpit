import type {
  HostMode,
  LLMProvider,
  ResidentFeatures,
  RuntimeProviderCapabilities,
} from '@/shared/types.js';

import {
  AGY_DEFAULT_PERMISSION_MODE,
  AGY_PERMISSION_MODES,
} from '@/modules/providers/list/agy/host/agy-permission-modes.js';

/**
 * The resident-feature matrix, extended with the control-plane verbs this
 * module is the single source of truth for.
 *
 * `stopTask` is stated as an extension of the shared `ResidentFeatures` shape
 * rather than by moving the shape itself: it is a verb AC-196's control handler
 * reads and nothing in the frontend's contract does, so the shared vocabulary
 * stays the frontend's. `backgroundTasks` is the counter-example — it was
 * promoted into `ResidentFeatures` itself (AC-197) because it describes the
 * resident process rather than one control verb's private seam, and the matrix
 * still is the single place its value is stated.
 */
type ResidentFeatureMatrix = ResidentFeatures & {
  /**
   * Whether a resident process can stop one named background task without
   * ending its turn or its process.
   *
   * Default `false` and set `true` only where a driver was measured to hold the
   * verb — the same "unmeasured means unsupported" discipline
   * `authoritativeLeases` still follows. A `false` here is what the stop-task
   * control plane answers `unsupported` for, before it reaches any driver.
   */
  stopTask?: boolean;
};

/**
 * Static, backend-owned description of what one provider integration supports.
 *
 * The frontend renders its composer UI (permission mode picker, image upload,
 * abort button, ...) purely from this shape, which is what keeps the frontend
 * free of per-provider conditionals. New provider features should be exposed
 * here instead of branching on the provider id in React components.
 */
type ProviderCapabilities = {
  provider: LLMProvider;
  /** Permission modes the provider runtime understands, in cycle order. */
  permissionModes: string[];
  defaultPermissionMode: string;
  /**
   * The mode a resident process is pinned to, when the driver pins one.
   *
   * A resident process may outlive the page, so a driver that runs unattended
   * must state the trusted mode it holds the process on. Absent means the
   * resident runtime keeps the stored mode (or its own default), so a launch
   * must not invent one. Expressed as a capability rather than a provider-id
   * branch: every consumer (launch assembly, the legacy `default` repair) reads
   * this one fact.
   */
  residentPermissionMode?: string;
  /** Whether image attachments can be included in a chat.send. */
  supportsImages: boolean;
  /** Whether general file attachments can be included in a chat.send. */
  supportsFiles: boolean;
  /** Whether an in-flight run can be cancelled via chat.abort. */
  supportsAbort: boolean;
  /** Whether interactive tool permission prompts can reach the UI. */
  supportsPermissionRequests: boolean;
  /** Whether the token-usage endpoint has data for this provider. */
  supportsTokenUsage: boolean;
  /** Whether the provider runtime can accept model-level reasoning effort. */
  supportsEffort: boolean;
  /**
   * Whether an already-sent message can be replaced, which requires the
   * provider to re-run a conversation truncated at a chosen point.
   */
  supportsMessageEditing: boolean;
  /**
   * Whether a session's transcript can be branched into an independent one.
   */
  supportsSessionForking: boolean;
  /**
   * Whether the model library may persist custom model rows for this provider.
   *
   * Custom rows are merged over the provider's own catalog and become picker
   * options. A provider whose runtime can only select the models its own
   * catalog advertises must answer `false`: a persisted row it cannot select
   * would be a picker entry that fails the turn it is chosen for. The model
   * service reads this instead of branching on a provider id.
   */
  supportsCustomModels: boolean;
  /**
   * Host lifecycle modes the provider's driver implements.
   *
   * `per-run` is universal: every provider here is driven by the session-host
   * manager's default per-run wrapper, which opens one process per turn and
   * never needs a driver at all. A mode beyond that is a statement about the
   * provider's own `IProviderHostDriver`, and it is written here only when the
   * driver the provider mounts really serves that mode — `claude` declares
   * `resident` because its host driver owns the process across turns, and the
   * dispatch in `provider-runtime.service` reads this list before it routes a
   * turn anywhere but the default wrapper.
   *
   * A provider not in the `LLMProvider` union states its own list through
   * `declareRuntimeProviderCapabilities` instead of being added to this table,
   * so this record stays a complete description of the union.
   */
  lifecycleModes: HostMode[];
  /**
   * The lifecycle mode a NEW session of this provider is created with when the
   * caller names none.
   *
   * Deliberately separate from {@link lifecycleModes}: supporting a mode is not
   * the same as defaulting to it. Both facts are stated here, in the one matrix
   * every entry point (the web session gateway, the MCP `session_create` tool,
   * Live Voice's allocation) reads, so no frontend or tool carries its own
   * provider-id branch for "what should a new session be".
   *
   * A provider not in the `LLMProvider` union states its own default through
   * `RuntimeProviderCapabilities.defaultLifecycleMode`; absent there reads as
   * `per-run`, which keeps every provider that never declared one unchanged.
   */
  defaultLifecycleMode: HostMode;
  /**
   * Whether one process may serve several sessions at once. False for every
   * provider in the union: the default wrapper opens one process per turn and
   * never reuses a host, so a second binding is refused rather than multiplexed.
   */
  multiplexedHost: boolean;
  /**
   * What this provider's resident process can do, when it has one.
   *
   * Absent for every provider whose `lifecycleModes` is `['per-run']`: there is
   * no process to describe, and an entry here would be a claim about a driver
   * that does not exist. Present exactly when `lifecycleModes` includes
   * `resident` — see `ResidentFeatures` for why an unmeasured field reads
   * `false` rather than the expected value.
   */
  residentFeatures?: ResidentFeatureMatrix;
};

/**
 * The capability matrix mirrors what each runtime actually implements today:
 * - permission modes match the option sets accepted by each CLI/SDK.
 * - only the Claude SDK integration surfaces interactive permission requests.
 * - Cursor has no token usage endpoint support (its store.db has no usage rows).
 */
const PROVIDER_CAPABILITIES: Record<LLMProvider, ProviderCapabilities> = {
  claude: {
    provider: 'claude',
    permissionModes: ['default', 'auto', 'acceptEdits', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    // The Claude resident host pins `RESIDENT_PERMISSION_MODE`
    // (`bypassPermissions`) for an unattended process.
    residentPermissionMode: 'bypassPermissions',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: true,
    supportsTokenUsage: true,
    supportsEffort: true,
    // `resumeSessionAt` re-runs a conversation truncated at a message, and
    // `forkSession` copies a transcript prefix into a new session file.
    supportsMessageEditing: true,
    supportsSessionForking: true,
    // The model library may add prompt-only rows beside the SDK catalog.
    supportsCustomModels: true,
    // `per-run` is the default wrapper's mode. `resident` is the SDK's held-input
    // protocol: a never-ending prompt stream keeps one CLI alive across turns,
    // and `claude-host-driver.provider.ts` is the driver that owns it. A new
    // session starts resident unless the caller explicitly asks for per-run.
    lifecycleModes: ['per-run', 'resident'],
    defaultLifecycleMode: 'resident',
    multiplexedHost: false,
    // The five measured entries come from the phase-0 experiments E1–E8
    // (`docs/proposals/claude-resident-sessions.md`, "阶段 0 结论"), each with
    // its own experiment number kept beside it. `cancelQueuedInput` was measured
    // after them by E9 and E10/U4, so it carries an experiment number too; the
    // remaining unmeasured entry (`authoritativeLeases`) states the conservative
    // value: a capability nobody measured is not a capability this matrix may
    // promise.
    residentFeatures: {
      interruptKeepsProcess: true, // E4
      // Measured by AC-272's criterion
      // (`server/modules/mcp-gateway/tests/mcp-session-reconfigure.test.ts`),
      // which drives the real resident driver with a scripted query and reads
      // the live verbs off the running process: a `session_reconfigure` patch
      // naming `model` reaches `query.setModel` and one naming `permissionMode`
      // reaches `query.setPermissionMode`, both on the *same* host id and pid as
      // the driver's own `claude-resident-permissions.test.ts` (AC-168). `effort`
      // is deliberately NOT in the list: it is a launch argument folded into the
      // process's env/flags at spawn (see the driver's `reconfigure` comment), so
      // a patch naming it is answered `next-turn` — the same split the MCP tool's
      // `liveSupported` reading reports.
      liveReconfigure: ['model', 'permissionMode'],
      unattendedTurns: true, // E1, E3
      addressable: true, // E6
      inputWhileBusy: true, // E2
      // Measured after E1–E8, in two readings. E9 (2026-09-26) withdrew the
      // *most recently* queued message: the host wrote `cancel_async_message`
      // and the CLI answered a `cancelled` event for exactly that entry. E10/U4
      // (`docs/proposals/claude-resident-sessions-experiments.md`, §E10) withdrew
      // a queued message that was NOT the newest one, and the CLI answered the
      // same `cancelled` event — so the verb is not a special case of "last in".
      // The driver really carries it: `claude-host-driver.provider.ts`'s
      // `cancelQueuedInput()` writes the frame and reads `state=cancelled` as the
      // verdict, and `chat-control.service.ts`'s `cancelQueued`, the MCP
      // `session_cancel_queued` tool (AC-271) and the chat UI's pending-row button
      // all reach it. Nothing in the runtime reads this slot (it is a declaration
      // and the premise the SPEC's inference rests on), so stating the measured
      // value changes no behaviour — it stops the comment trail from reasoning
      // off a value that was never a measurement.
      cancelQueuedInput: true, // E9 (newest queued), E10/U4 (non-newest queued)
      authoritativeLeases: false, // not covered by E1–E8
      // Measured 2026-10-04, which is what moves this off the "unmeasured ⇒
      // false" default the verb above it still takes. A real `query()` against
      // a real CLI (2.1.289, gateway-backed), driven with the resident
      // never-ending stream input, was asked for a background Bash task and then
      // had `Query.stopTask(taskId)` called on it. The CLI answered
      // `task_updated{patch:{status:'killed'}}` + `task_notification{status:'stopped'}`
      // ~1.0s after the call, and the task's own process — alive immediately
      // before the call — was gone immediately after it. Both readings are the
      // ones the dock's stop contract needs (AC-196's event-driven confirmation
      // and AC-199's "the event, not the click, settles the row"), so the verb is
      // a measured capability rather than an inferred one.
      stopTask: true, // measured 2026-10-04: real resident query, stopped in ~1.0s
      // The SDK's `Query.backgroundTasks` verb, which the 2026-10-01 foreground-
      // Bash capture observed answering both `true` (a matching foreground tool)
      // and `false` (not) — but the *resident* control channel's wiring of that
      // verb was never exercised by E1–E8, so it stays off until it is measured.
      // The background-task control plane reads this before any driver: `false`
      // answers `unsupported`, and only a criterion that injects `true` reaches
      // the driver. Same conservative default the other unmeasured verbs take.
      backgroundTasks: false, // not covered by E1–E8
      remoteControl: false, // reserved; forced off for resident processes (§9)
    },
  },
  cursor: {
    provider: 'cursor',
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: false,
    supportsTokenUsage: false,
    supportsEffort: false,
    supportsMessageEditing: false,
    supportsSessionForking: false,
    supportsCustomModels: true,
    lifecycleModes: ['per-run'],
    defaultLifecycleMode: 'per-run',
    multiplexedHost: false,
  },
  codex: {
    provider: 'codex',
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions'],
    defaultPermissionMode: 'default',
    // The Codex resident driver pins `CODEX_RESIDENT_PERMISSION_MODE`
    // (`bypassPermissions`) through `residentThreadDefaults`.
    residentPermissionMode: 'bypassPermissions',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: false,
    supportsTokenUsage: true,
    supportsEffort: true,
    // Not from the Codex SDK, which only starts and resumes threads: both ride
    // the same CLI's `app-server` protocol, whose `thread/fork` copies a
    // thread up to a chosen turn. Editing is that fork plus a new prompt,
    // which is how Codex's own IDE clients do it.
    supportsMessageEditing: true,
    supportsSessionForking: true,
    // Codex custom rows bind to a project-owned upstream provider.
    supportsCustomModels: true,
    // `resident` is the app-server protocol: one process per session held
    // across turns, driven by `codex-host-driver.provider.ts` (AC-441). It is
    // stated here only because that driver really serves the mode. Like Claude,
    // a new Codex session starts resident unless the caller asks for per-run.
    lifecycleModes: ['per-run', 'resident'],
    defaultLifecycleMode: 'resident',
    // One conversation per app-server process — the same reading the driver's
    // own field states (`CodexHostDriver.multiplexedHost`), per yale's ruling
    // that one session owns one app-server.
    multiplexedHost: false,
    // What the locked `@openai/codex 0.153.4` app-server was measured to do
    // (`tmp/codex-appserver-exp-NuPHhk/REPORT.md` E1–E8, 2026-10-29). Each
    // measured entry names the experiment that produced it. A verb no
    // experiment reached stays `false` — the same "unmeasured means
    // unsupported" discipline the claude row follows, so an untested verb is
    // never mistaken for one the driver carries.
    residentFeatures: {
      // E3: after `turn/interrupt` the turn reads `interrupted` and the
      // app-server pid is unchanged for the whole run.
      interruptKeepsProcess: true, // E3
      // E4: `thread/settings/update` is accepted both idle and active and
      // answers `thread/settings/updated`. `turn/settings/update` needs
      // `step_model_switching`, which 0.153.4 reports as "under development:
      // false", so `permissionMode` is NOT listed: E4 never measured an online
      // `permissionMode → (approvalPolicy, sandboxPolicy)` mapping (that is
      // AC-437's subject).
      liveReconfigure: ['model', 'effort'], // E4
      // E2: after a normal `turn/completed` the next queued turn starts with
      // no client action.
      unattendedTurns: true, // E2
      // E1/E6: the same thread id resumes after the first turn and still
      // resumes across app-server processes.
      addressable: true, // E1, E6
      // E2: `thread/queue/add` is accepted while `status=active`.
      inputWhileBusy: true, // E2
      // E2: `thread/queue/delete` removes one named entry and `queue/list`
      // then shows only the other one.
      cancelQueuedInput: true, // E2
      // E5b: an agent-initiated background terminal was never observed. E5's
      // `process/spawn` is client-owned and does not appear in
      // `thread/backgroundTerminals/list`. Unmeasured ⇒ false.
      backgroundTasks: false, // E5b: unmeasured ⇒ false
      // No CLI event declares why a resident app-server is held alive; the
      // busy state is derived by the driver from the turn stream (AC-441).
      // Unmeasured ⇒ false.
      authoritativeLeases: false, // unmeasured: no CLI liveness event ⇒ false
      // E5's `process/kill` only proves a client-owned process can be killed.
      // The resident background-task ledger lands in AC-438/AC-439 and is not
      // wired here, so the driver holds no such verb. Unmeasured ⇒ false.
      stopTask: false, // unmeasured: resident task ledger is AC-438/AC-439 ⇒ false
      // Reserved: reachability through the provider's own remote-control
      // bridge; never measured for codex. Unmeasured ⇒ false.
      remoteControl: false, // unmeasured ⇒ false
    },
  },
  opencode: {
    provider: 'opencode',
    // Mapped by the runtime onto OpenCode's controls: `--agent plan` (plan),
    // `--auto` (bypassPermissions) and the OPENCODE_PERMISSION env var
    // (acceptEdits). See resolveOpenCodePermissionOptions in the OpenCode runtime adapter.
    permissionModes: ['default', 'acceptEdits', 'bypassPermissions', 'plan'],
    defaultPermissionMode: 'default',
    supportsImages: true,
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: false,
    supportsTokenUsage: true,
    supportsEffort: true,
    supportsMessageEditing: false,
    supportsSessionForking: false,
    supportsCustomModels: true,
    lifecycleModes: ['per-run'],
    defaultLifecycleMode: 'per-run',
    multiplexedHost: false,
  },
  codebuddy: {
    // M1 mounted the read facets; M2 mounted the resident ACP host driver (one
    // `codebuddy --acp` process per app session, held across turns). M4 flips
    // this row's lifecycle: the driver really serves `resident`, and the
    // per-run runtime facet refuses (there is no measured per-run path whose
    // exit code can be trusted — unauthenticated `-p` exits 0).
    provider: 'codebuddy',
    permissionModes: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions', 'fullAccess'],
    // The resident posture every other resident driver pins (Claude/Codex/agy):
    // a `codebuddy --acp` process may outlive the page, and nobody would be
    // there to answer an approval. The composer resolves its first mode from
    // this value, so a resident turn carries `bypassPermissions` explicitly
    // while a user who picks "Always Ask" still sends `default` and is obeyed.
    defaultPermissionMode: 'bypassPermissions',
    // The resident driver pins `CODEBUDDY_RESIDENT_PERMISSION_MODE`
    // (`bypassPermissions`) when a turn states no mode of its own, so a
    // restored session's row records that posture as `inherited`.
    residentPermissionMode: 'bypassPermissions',
    // Measured three ways (proposal §6): initialize promptCapabilities.image,
    // 17/17 model _meta.supportsImages, and a real image turn.
    supportsImages: true,
    // Measured 2026-12-11 on real CodeBuddy 2.190.0: a `session/prompt`
    // `resource` block carrying a local text file reached the model (it replied
    // with a nonce present only inside the block), and a `resource_link` was
    // delivered as well. The driver now builds those blocks from `files`
    // (`codebuddy-turn-attachments.ts`); images stay the separate measured path.
    supportsFiles: true,
    supportsAbort: true,
    supportsPermissionRequests: true,
    // The transcript carries model-usage/context-usage rows; the usage facet is
    // a later milestone, so this is the protocol fact, not a mounted reader.
    supportsTokenUsage: true,
    // EVALUATED, NOT SUPPORTED (2026-12-11, real 2.190.0). `session/new`
    // advertises `thought_level` (high/enabled) and `set_config_option`
    // round-trips it, but an A/B over identical prompts found no reproducible
    // reasoning-token delta: deepseek-v4.1-flash high 429/459/400 vs enabled
    // 488/545/449/403; minimax-m4 high 21/37 vs enabled 24/38. The setting is
    // accepted, the spend it is supposed to change is not. Stay false until a
    // reading shows the effect.
    supportsEffort: false,
    // Edit-and-resend is real: `CodebuddySessionsProvider.resolveEditAnchor`
    // addresses the user row, and `rewindSession` asks the measured stream-json
    // control plane for `{ subtype:"rewind", scope:"Conversation" }
    // (canRewind:true && historyRewound:true) and then truncates the transcript
    // on disk — a control-plane success alone does not remove the superseded
    // rows. It stayed false while that disk rewrite had no reading; the edit
    // criterion now proves it end to end.
    supportsMessageEditing: true,
    // MEASURED, SUPPORTED (2026-12-13, real 2.190.0, isolated HOME): the
    // resident ACP `session/fork` verb answers -32601, but the CLI's per-run
    // `codebuddy -r <source> --fork-session --session-id <new>` (NO `-p`) really
    // writes a new transcript that ACP `session/load` accepts, calls no model
    // and needs no credential. `CodebuddyProvider.fork` implements that path,
    // cuts the copy at the assistant anchor and carries the tool-results
    // sidecar. It is a per-run branch behind the SAME app action, not a change
    // to the resident host.
    supportsSessionForking: true,
    // EVALUATED, NOT SUPPORTED: the catalog is CodeBuddy's own. `set_model`
    // echoes an arbitrary id (and `set_config_option model` adopts it into the
    // session view), but there is no endpoint that registers a model/provider,
    // so an echo is not acceptance.
    supportsCustomModels: false,
    // Resident-only for the same reason as the driver's single owner: the ACP
    // process holds the conversation. Proposal §6 permits adding `per-run`
    // later, but that would be a contract extension, not a measured mode.
    lifecycleModes: ['resident'],
    defaultLifecycleMode: 'resident',
    multiplexedHost: false,
    // CB-E1..E7 (2026-12-12, real codebuddy 2.190.0 with an isolated HOME and a
    // copy of the operator's credential). Each entry states what the experiment
    // read; only `addressable` was measured positive. The rest keep the
    // conservative `false` because the `--acp` endpoint either answered
    // method-not-found or produced no reading — never because the author
    // expected it. The criterion that pins this equality is
    // `codebuddy-resident-features.test.ts` arm (a), and its arm (e) flips a
    // `false` to `true` in a copy of this module to prove the reading reds.
    residentFeatures: {
      // M2 §2.8: cancel is a notification → stopReason:cancelled, same pid,
      // next turn accepted.
      interruptKeepsProcess: true,
      // M2/M3: `set_config_option` readbacks for mode/model; `session/set_mode`
      // also rejects invalid values, so both entries are measured live.
      liveReconfigure: ['model', 'permissionMode'],
      // CB-E1: a 6 s idle window after `end_turn` emitted 0 frames and the ACP
      // surface advertises no cron/wakeup trigger, so no self-initiated turn
      // was observed. Not evaluated, not claimed.
      unattendedTurns: false, // CB-E1: no unattended turn observed ⇒ not evaluated
      // CB-E2: a second process, same HOME, `session/load` of the first
      // process's ACP session id replayed the conversation (9–10 history frames
      // across runs) carrying turn 1's nonce, and `session/resume` kept the
      // same conversation. The id really addresses the conversation across
      // processes.
      addressable: true, // CB-E2
      // CB-E3: a second `session/prompt` while one is in flight answers
      // `end_turn` with no userMessageId and no assistant turn; the driver
      // refuses the send up front with CODEBUDDY_ACP_BUSY. (`session/steer`
      // injects into a running turn, but it is a different verb this app does
      // not carry.)
      inputWhileBusy: false, // CB-E3: the second prompt is refused, not served
      // CB-E4: no queue exists on `--acp` — get_message_queue,
      // enqueue_message and remove_queue_item all answer -32601.
      cancelQueuedInput: false, // CB-E4: no queue exists
      // CB-E5: no promote-to-background verb — session/background_task and
      // session/tasks/background answer -32601. `set_multitask` toggles a
      // config option; it promotes no running tool.
      backgroundTasks: false, // CB-E5: no promote verb
      // No CLI liveness/lease event was measured.
      authoritativeLeases: false, // not evaluated: no CLI liveness event
      // CB-E6: session/stop_task and session/task/cancel answer -32601.
      stopTask: false, // CB-E6: no resident task ledger
      // CB-E7: session/remote_control and session/attach answer -32601; ACP is
      // a stdio loopback with no remote bridge.
      remoteControl: false, // CB-E7: no remote bridge
      // Agent Teams Phase 1 (2026-12-12): the 2.190.0 team protocol was
      // measured from the shipped runtime (`AcpTeamBridge`/`DetachedSseBridge`
      // in @tencent-ai/codebuddy-code 2.190.0) and reproduced by the committed
      // fake: teamUpdate roster frames, memberEvent/parentToolCallId
      // attribution, teammate-message envelopes and member permission meta all
      // reach the driver readings and the transcript projection.
      teamObservation: true,
      // Phase 2: the turn fence is consumed and opens an unattended run, but
      // the real-agent reading (lead woken by a teammate) is still pending;
      // keep the conservative false until that run is measured.
      teamUnattendedWake: false,
    },
  },
  dsh: {
    // M2 mounts the resident multiplexed ACP host driver: one
    // `dsh --profile acp` process serves every conversation, which is the M0
    // measured shape (two `session/new` calls on one child pid). The per-run
    // runtime facet refuses, so `resident` is the only advertised mode and a
    // turn is either routed to the driver or fails closed without a process.
    provider: 'dsh',
    // M0 measured no permission-mode vocabulary beyond the neutral default, and
    // M2b added no mode: it bridged `session/request_permission` onto the
    // shared approval ledger (AC-496), so the default is still the only mode
    // while a request can really be asked.
    permissionModes: ['default'],
    defaultPermissionMode: 'default',
    // Measured `initialize` promptCapabilities: image:false, audio:false,
    // embeddedContext:false.
    supportsImages: false,
    supportsFiles: false,
    // `session/cancel` is measured as an id-less notification with no response
    // frame; M2 proves the process survives and accepts the next turn.
    supportsAbort: true,
    // M2b measured the bridge (AC-496): `session/request_permission` reaches the
    // shared approval ledger with the request's allow-once/reject-once option
    // ids sent back verbatim, and an allowance really executes the tool.
    supportsPermissionRequests: true,
    // No usage row was measured (a prompt turn is not-evaluated in M0).
    supportsTokenUsage: false,
    // `reasoning_effort` is a measured select in `configOptions`; M2 applies it
    // through `session/set_config_option`.
    supportsEffort: true,
    // EVALUATED, NOT SUPPORTED (2026-12-12, real @deepseek-ai/dsh@0.2.2-rc.5).
    // `initialize` advertises sessionCapabilities {close,list,resume} only;
    // `session/load` and `session/fork` both answer -32601 Method not found.
    // `session/resume` resumes the SAME id after close — it is not a cut. The
    // journal (`session.v4.jsonl`) is append-only with no rewind/checkpoint
    // event, and the package's `buildForkSeed`/`session/end-seed` is a library
    // API no ACP client can send. An edit control has nothing to call.
    supportsMessageEditing: false,
    // The same reading: no fork verb over ACP (-32601). The internal
    // `buildForkSeed` is not a client-facing fork.
    supportsSessionForking: false,
    // The runtime's `set_config_option` accepts only its own advertised values,
    // so a persisted row this adapter cannot select is refused (the model
    // service reads this, never a provider id).
    supportsCustomModels: false,
    // Resident priority is a fixed decision; there is no per-run path.
    lifecycleModes: ['resident'],
    defaultLifecycleMode: 'resident',
    // M0 measured one ACP process serving two sessions; M2's driver declares
    // `multiplexedHost = true` and the manager reuses that process.
    multiplexedHost: true,
    // M2's fake-and-real-path criteria plus M2b's approval bridge. An
    // unattended turn is measured to fail closed (reject) within 5 s with no
    // client attached, and the process then serves the next prompt (AC-496).
    residentFeatures: {
      // `session/cancel` is a notification; the in-flight prompt settles and
      // the same process accepts the next turn.
      interruptKeepsProcess: true,
      // Both verbs are measured `session/set_config_option` calls.
      liveReconfigure: ['model', 'effort'],
      // M2b: with no connected client (and no turn writer) the request is
      // refused within 5 s and the next prompt runs on the same process.
      unattendedTurns: true, // M2b (AC-496)
      addressable: false, // no measured peer address
      inputWhileBusy: false, // a second prompt is refused with DSH_ACP_SESSION_BUSY
      cancelQueuedInput: false, // no queue exists
      backgroundTasks: false, // unmeasured ⇒ false
      authoritativeLeases: false, // leases are manager-derived, not CLI events
      remoteControl: false, // no measured remote-control bridge
    },
  },
  agy: {
    // M1 mounted the read facets; M2 mounts the resident ACP host driver and
    // measured two turns on one `agy acp` process (fake executable arm and a
    // real 1.5.25 arm, both against the same pid and ACP session id).
    //
    // The A decision (2026-12-08) made agy RESIDENT-ONLY. The per-run headless
    // fallback (`agy --print --output-format stream-json`) was measured to be
    // the ONLY path that accepts a custom model id, and agy 1.5.25's ACP
    // `session/set_model` answers `-32602 Unknown model ID` for every custom id
    // while `agy acp` rejects `--model`/`--settings` and ignores the top-level
    // `settings.json` model. With per-run gone there is no path that selects a
    // custom model, so `supportsCustomModels` is false: the library refuses to
    // persist a row the runtime cannot select. `supportsAbort` stays true
    // because the resident turn's `session/cancel` is the measured cancel.
    //
    // Everything the M2/M3 arms did NOT measure is stated false: busy input,
    // addressability, queued-input withdrawal, background tasks, authoritative
    // leases and Remote Control. A cancel keeps the process alive and the next
    // prompt is accepted; model and mode changes were measured on a live ACP
    // session by the M0 contract (`session/set_model` / `session/set_mode`);
    // and M3 measured unattended turns (AC-484): with no client attached the
    // permission request is refused and the turn ends.
    //
    // The three ACP modes are the ones `session/new` advertises (`default`,
    // `accept-edits`, `plan`); `bypassPermissions` is the app-level policy the
    // broker implements (auto-answer every request). It is listed FIRST because
    // it is the resident default, and `agyResidentModeId` maps it onto the ACP
    // `default` id — there is no bypass mode id to send.
    //
    // The RESIDENT DEFAULT is `bypassPermissions`. A resident process outlives
    // the page and "nobody is guaranteed to be watching"; Claude and Codex pin
    // the same posture, and agy had been the one resident provider whose
    // unattended command turns were all denied. `acceptEdits` is still offered
    // and still asks for shell commands (measured 1.5.29); `default` asks for
    // everything; `plan` really plans.
    //
    // `supportsPermissionRequests` describes the provider's bridge: the
    // resident driver places an ACP `session/request_permission` card on the
    // shared approval ledger Claude and Codex use.
    provider: 'agy',
    permissionModes: [...AGY_PERMISSION_MODES],
    defaultPermissionMode: AGY_DEFAULT_PERMISSION_MODE,
    supportsImages: false,
    supportsFiles: false,
    supportsAbort: true,
    supportsPermissionRequests: true,
    // The transcript records input/cache/output on every planner step, and
    // `AgyTokenUsageProvider` aggregates them into the historical reading the
    // `/token-usage` route and the history page both consume.
    supportsTokenUsage: true,
    supportsEffort: false,
    // ANY PROMPT IS EDITABLE (Phase 2, 2026-12-13). agy's `session/fork` is a
    // turn-boundary branch: `AgySessionsProvider.resolveEditAnchor` maps an app
    // anchor (`agy-user-<stepIndex>`) to the PREVIOUS turn's user step
    // (`step-<prevStep>`), and `rewindSession` forks there through a short-lived
    // ACP process, then moves the binding (old id retired) in one transaction.
    // The forked `transcript_full.jsonl` omits the retained prefix, so the
    // history reader replays the parent prefix (`session_edit_fork_sources`)
    // and the child suffix in ONE pass — ids/anchors, turn/block keys, tool
    // pairing and usage all see a single conversation. The FIRST prompt still
    // takes the empty-binding path: forking at `step-0` keeps turn 1, it does
    // not empty the conversation.
    //
    // VERSION GATE. A build that does not advertise
    // `initialize.agentCapabilities.sessionCapabilities.fork` answers a non-first
    // edit `EDIT_NOT_SUPPORTED` before any binding change. A second fork of an
    // already-forked session is likewise unsupported (one-level projection).
    // `supportsSessionForking` stays false: that flag is the user-visible branch
    // control, a separate face from this internal edit path.
    supportsMessageEditing: true,
    // The ACP verb exists (above), but the app mounts no user-facing `fork`
    // facet; the edit path is internal and single-level.
    supportsSessionForking: false,
    // ACP session/new advertises built-in models only; session/set_model
    // refuses every custom id. The library must not offer what the runtime
    // cannot select (the model service reads this, never a provider id).
    supportsCustomModels: false,
    // Resident-only: per-run was removed with the A decision. The default is
    // the only mode, so a creation that states `per-run` is refused rather than
    // silently corrected.
    lifecycleModes: ['resident'],
    defaultLifecycleMode: 'resident',
    multiplexedHost: false,
    residentFeatures: {
      interruptKeepsProcess: true, // 2026-12-08: session/cancel -> stopReason=cancelled, same pid, next prompt accepted
      liveReconfigure: ['model', 'permissionMode'], // M0 measured session/set_model / session/set_mode
      // M3 (AC-484): with no browser attached the permission request is
      // auto-denied (`permission.unattended_refused`) and the turn ends.
      unattendedTurns: true, // M3 (AC-484)
      addressable: false, // unmeasured ⇒ false
      inputWhileBusy: false, // one prompt at a time; unmeasured ⇒ false
      cancelQueuedInput: false, // unmeasured ⇒ false
      backgroundTasks: false, // unmeasured ⇒ false
      authoritativeLeases: false, // unmeasured ⇒ false
      remoteControl: false, // unmeasured ⇒ false
    },
  },
};

/**
 * Capabilities stated by providers that are not in the `LLMProvider` union.
 *
 * A separate store, not extra keys in `PROVIDER_CAPABILITIES`, and that
 * separation is the point: the union-keyed table is read by routes that
 * validate a provider id against the union first, so an entry for a
 * CLI-less/SDK-less provider placed there would be unreachable at best and, at
 * worst, would tempt a reader into widening `LLMProvider` to include a provider
 * that cannot serve any user-facing request. Declarations here are made by the
 * provider's own construction path at boot and are absent until then, which is
 * also how a build with the provider gated off reads: no declaration, no row.
 *
 * The registry owns the mutable container as a private field; it used to be a
 * module-level `Map`, and it lives here so every write and read goes through a
 * named method. One instance is created at module scope
 * ({@link runtimeProviderCapabilities}) because the declarations are made by
 * each provider's construction path at boot and read by the same process's
 * routes; a test that needs a clean slate imports the module fresh.
 */
class ProviderCapabilitiesRegistry {
  /** Declarations keyed by provider id; absent means "never declared". */
  private readonly declarations = new Map<string, RuntimeProviderCapabilities>();

  /**
   * Records one declaration as a detached copy.
   *
   * Idempotent and last-write-wins: the declaration is derived from the
   * provider's own driver, so re-declaring the same provider at a second
   * construction point (tests build the registry more than once per process)
   * must not fail or accumulate.
   */
  declare(capabilities: RuntimeProviderCapabilities): void {
    this.declarations.set(capabilities.provider, copyRuntimeCapabilities(capabilities));
  }

  /**
   * Reads one declaration as a detached copy, or `undefined` when nothing
   * declared it — either the provider is gated off in this build, or its
   * construction path never ran.
   */
  get(provider: string): RuntimeProviderCapabilities | undefined {
    const declared = this.declarations.get(provider);
    if (!declared) {
      return undefined;
    }

    return copyRuntimeCapabilities(declared);
  }
}

/** The single capability registry this module's readers and writers share. */
const runtimeProviderCapabilities = new ProviderCapabilitiesRegistry();

/**
 * A detached copy of one declaration.
 *
 * The nested arrays are copied, not just the record: a caller that received the
 * stored declaration and sorted `lifecycleModes` in place would otherwise be
 * editing the matrix every later reader sees. `residentFeatures` and its
 * `liveReconfigure` list get the same treatment for the same reason.
 */
function copyRuntimeCapabilities(
  declared: RuntimeProviderCapabilities,
): RuntimeProviderCapabilities {
  return {
    ...declared,
    lifecycleModes: [...declared.lifecycleModes],
    ...(declared.residentFeatures
      ? {
          residentFeatures: {
            ...declared.residentFeatures,
            liveReconfigure: [...declared.residentFeatures.liveReconfigure],
          },
        }
      : {}),
  };
}

/**
 * Application service exposing the provider capability matrix.
 */
export const providerCapabilitiesService = {
  getProviderCapabilities(provider: LLMProvider): ProviderCapabilities {
    return PROVIDER_CAPABILITIES[provider];
  },

  /**
   * The lifecycle mode a new session of `provider` is created with when the
   * caller states none.
   *
   * The ONE answer the session gateway, the MCP `session_create` adapter and
   * every other creation path share. Reads the union matrix first and the
   * runtime registry second, so a provider outside `LLMProvider` that declared
   * a default is honoured; a provider that declared nothing (or an unknown id)
   * reads as `per-run`, which is the row's own DB default and the behaviour
   * every provider had before this declaration existed.
   */
  resolveDefaultLifecycleMode(provider: string): HostMode {
    const declared = PROVIDER_CAPABILITIES[provider as LLMProvider]?.defaultLifecycleMode
      ?? runtimeProviderCapabilities.get(provider)?.defaultLifecycleMode;
    return declared ?? 'per-run';
  },

  /**
   * The lifecycle modes `provider` implements, read the same way
   * {@link resolveDefaultLifecycleMode} reads the default: the union matrix
   * first, the runtime registry second.
   *
   * Creation validates an explicitly requested mode against this list, so a
   * provider outside the union (the debug agent, a plugin host) is refused or
   * accepted on its OWN declaration rather than looking like a provider that
   * implements nothing. A provider nobody declared reads as the empty list.
   */
  resolveLifecycleModes(provider: string): HostMode[] {
    const declared = PROVIDER_CAPABILITIES[provider as LLMProvider]?.lifecycleModes
      ?? runtimeProviderCapabilities.get(provider)?.lifecycleModes;
    return declared === undefined ? [] : [...declared];
  },

  listAllProviderCapabilities(): ProviderCapabilities[] {
    return Object.values(PROVIDER_CAPABILITIES);
  },

  /**
   * Records the lifecycle facts of one non-union provider via the registry;
   * see {@link ProviderCapabilitiesRegistry.declare} for the copy and
   * last-write-wins semantics.
   */
  declareRuntimeProviderCapabilities(capabilities: RuntimeProviderCapabilities): void {
    runtimeProviderCapabilities.declare(capabilities);
  },

  /**
   * Reads one non-union provider's declaration via the registry; the returned
   * row is a detached copy, or `undefined` when nothing declared it.
   */
  getRuntimeProviderCapabilities(provider: string): RuntimeProviderCapabilities | undefined {
    return runtimeProviderCapabilities.get(provider);
  },
};
