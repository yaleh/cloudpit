import type { HostTurnInput, ResidentFeatures } from './cli-session.js';
import type { HostMode } from './primitives.js';
import type { LLMProvider } from './provider-message.js';
import type { ProviderRuntimeContext, ProviderRuntimeWriter } from './provider-launch.js';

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
 *
 * It is stated ONCE, beside the provider's registration, and every reader
 * (the capability service, the runtime dispatch, the routes) reaches it through
 * the registry's typed descriptor rather than re-deriving it from a provider
 * name.
 */
export type ProviderCapabilities = {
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
  /** Effort levels this runtime accepts (empty exactly when `supportsEffort` is false); merged as `EFFORT_LEVELS`. */
  effortLevels: string[];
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
   * driver the provider mounts really serves that mode.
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
 * The one verb a resident host driver must carry for the dispatch to route a
 * turn into the process it holds.
 *
 * The control verbs (`stopTask`, `background`, the busy-input readings) are read
 * structurally by the dispatch and deliberately not restated here: they are
 * capabilities of one driver, and a provider that mounts none of them must still
 * be describable.
 */
export type ProviderResidentTurnEntry = {
  run(
    appSessionId: string,
    turn: HostTurnInput,
    writer: ProviderRuntimeWriter,
    context: ProviderRuntimeContext,
  ): Promise<unknown>;
};

/**
 * The narrow identity of the provider implementation a descriptor names.
 *
 * Deliberately structural (just the id the registry keys by) rather than
 * `IProvider`: `interfaces.ts` imports the types barrel, so naming `IProvider`
 * here would close a file-level type cycle. A full implementation is assignable
 * to this shape, and identity comparison (`descriptor.provider === provider`)
 * still means "this is the registered instance".
 */
export type ProviderImplementationIdentity = {
  readonly id: LLMProvider;
};

/**
 * One provider's execution composition, resolved at registration.
 *
 * This is the SINGLE typed source the runtime dispatch reads: it pairs the
 * mounted implementation with the capability row it was registered under and
 * the resident turn entry its driver serves. Call sites resolve provider
 * execution from this record instead of recombining a provider name, the
 * capability table and a driver-shape check.
 */
export type ProviderDescriptor = {
  readonly provider: ProviderImplementationIdentity;
  /**
   * The union capability row, when this provider is a member of `LLMProvider`.
   * Absent for a runtime-registered id (the debug agent), whose lifecycle
   * facts are stated through `declareRuntimeProviderCapabilities` instead and
   * read through {@link lifecycleModes}.
   */
  readonly capabilities: ProviderCapabilities | undefined;
  /**
   * Lifecycle modes the provider declares — the union row's list, or the
   * runtime declaration for an id outside the union. Empty when nothing
   * declared the provider.
   */
  readonly lifecycleModes: readonly HostMode[];
  /**
   * The resident turn entry the mounted driver serves, or null.
   *
   * Non-null exactly when the provider declares `resident` AND its host driver
   * carries `run`; a driver that cannot run turns therefore never routes one,
   * and the dispatch does not re-derive that from a partial interface.
   */
  readonly residentEntry: ProviderResidentTurnEntry | null;
};
