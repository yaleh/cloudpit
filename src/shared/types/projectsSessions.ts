/** Application-level types: projects, sessions, releases and the server feature switches. */
import type { LLMProvider } from '@/shared/types/providerModels';

//----------------- PROJECTS AND SESSIONS ------------

/** Identifies the workspace pane the user is looking at; plugin panes are namespaced by plugin id. */
export type AppTab = 'chat' | 'files' | 'shell' | 'git' | 'tasks' | 'quay' | 'architecture' | 'browser' | `plugin:${string}`;

/**
 * How a session's provider process is owned for the session's lifetime.
 *
 * Stated by the backend capability matrix (`defaultLifecycleMode`) and chosen
 * once, when the session row is created: `resident` keeps one process across
 * turns, `per-run` opens one per turn. The browser never infers it from a
 * provider id. Mirrors the server's `HostMode`; `wireContractTypeSync` reads
 * both declarations, so adding a mode on one side reds the run.
 */
export type SessionLifecycleMode = 'per-run' | 'resident';

/**
 * Where a session's recorded permission mode came from.
 *
 * `explicit` means the user picked it in the composer and a send recorded it;
 * `inherited` means a resident launch/restore recorded a posture the session
 * never chose; `legacy` means the row predates provenance tracking. The restore
 * notice offers an exit only for the latter two. Mirrors the server's
 * `SessionPermissionModeSource`; `wireContractTypeSync` reads both declarations,
 * so renaming a member on one side reds the run.
 */
export type SessionPermissionModeSource = 'explicit' | 'inherited' | 'legacy';

/**
 * What the provider capability matrix says about one provider's session
 * lifecycle, as the new-session switch needs it.
 *
 * `defaultLifecycleMode` is null until the capability response has arrived, so
 * the switch stays hidden rather than guessing. Used by
 * `useProviderCapabilities`, `useNewSessionLifecycle`, and the chat controller.
 */
export type ProviderLifecycleDefault = {
  supportsResident: boolean;
  /**
   * Whether the provider implements `per-run`. The switch flips BETWEEN the two
   * modes, so it is offered only when both are implemented: a resident-only
   * provider (agy) has nothing to switch to, and a per-run-only provider has
   * nothing to switch from. Read from `lifecycleModes`, never from a provider id.
   */
  supportsPerRun: boolean;
  defaultLifecycleMode: SessionLifecycleMode | null;
  /**
   * Whether a resident process accepts a prompt while a turn is already in
   * flight. Optional because every existing fixture predates the fact; an
   * absent value means "the historical resident behaviour" (accepted), so a
   * provider whose process refuses busy input must declare `false`.
   */
  acceptsBusyInput?: boolean;
};

/** A message queued to be sent to a session at a future time. */
export type ScheduledMessage = {
  id: string;
  sessionId: string;
  content: string;
  options: Record<string, unknown>;
  /** ISO instant, so the schedule does not move when the user changes time zone. */
  scheduledFor: string;
  status: 'pending' | 'sent' | 'failed' | 'cancelled';
  /** Why it did not go, when `status` is `failed`. */
  failureReason: string | null;
  createdAt: string;
};

/** A single conversation inside a project, as returned by the sessions API and rendered in the sidebar and chat. */
export type ProjectSession = {
  id: string;
  title?: string;
  summary?: string;
  name?: string;
  createdAt?: string;
  created_at?: string;
  updated_at?: string;
  lastActivity?: string;
  messageCount?: number;
  provider?: LLMProvider;
  // App id of the session this one was branched from, or null/absent when it
  // started on its own. The sidebar keeps a fork beside its source and renders a
  // branch marker from it, so a fork is never mistaken for a duplicate row.
  forkedFromSessionId?: string | null;
  __provider?: LLMProvider;
  // Tags the session with the owning project's DB `projectId` so UI handlers
  // (session switching, sidebar focus, etc.) can match against selectedProject.
  __projectId?: string;
  [key: string]: unknown;
};

//----------------- RELEASES ------------

/** The latest GitHub release for the app, rendered by the update prompt and the About tab. */
export type ReleaseInfo = {
  title: string;
  body: string;
  htmlUrl: string;
  publishedAt: string;
};

/** How this Cloudpit install was obtained; decides whether the UI offers a self-update action. */
export type InstallMode = 'git' | 'npm';

//----------------- SERVER FEATURES ------------

/**
 * The server-level switches `GET /api/settings/features` publishes.
 *
 * The server reads its settings file once at boot; this is the reading that reaches the
 * browser without a rebuild. `cockpit.enabled` ships false: a release hides the cockpit's
 * page, its mode switch and its entry points unless an operator opts in. A client must treat
 * anything other than a positive `true` as off, so an older server (404) or a malformed answer
 * cannot expose the feature by accident.
 */
export type ServerFeatures = {
  /** Whether the experimental cockpit (stage + phone remote) is enabled for this server run. */
  cockpit: { enabled: boolean };
};
