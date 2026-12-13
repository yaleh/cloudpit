/** Project workspace surfaces: creation wizard, shell props, provider auth, transcript export, the architecture refresh lifecycle and the injectable clock. */
import type { NavigateFunction } from 'react-router-dom';

import type { DiffLine } from '@/shared/types/chatComposer';
import type { ChatMessage } from '@/shared/types/chatMessages';
import type { LLMProvider } from '@/shared/types/providerModels';
import type { Project } from '@/shared/types/quay';

//----------------- PROJECT CREATION WIZARD ------------

/** The one-based index of the step currently shown by the project-creation wizard: 1 configures the workspace, 2 reviews it before creation. */
export type WizardStep = 1 | 2;

/** How the project-creation wizard authenticates a GitHub clone: reuse a 'stored' credential, enter a 'new' token, or use 'none' and rely on public access or an SSH key. */
export type TokenMode = 'stored' | 'new' | 'none';

/** One filesystem directory returned by the browse-filesystem endpoint, used to populate workspace-path autocomplete and the folder browser. */
export type FolderSuggestion = {
  name: string;
  path: string;
  type?: string;
};

/** A stored GitHub token credential as returned by the credentials endpoint, listed so the user can pick which token authenticates a clone. */
export type GithubTokenCredential = {
  id: number;
  credential_name: string;
  is_active: boolean;
};

/** The full set of user-entered values carried across the project-creation wizard's steps, owned by ProjectCreationWizard and passed down to each step. */
export type WizardFormState = {
  workspacePath: string;
  githubUrl: string;
  tokenMode: TokenMode;
  selectedGithubToken: string;
  newGithubToken: string;
};

//----------------- PROJECT WORKSPACE ------------

/** The shared WebSocket connection and its send function, threaded through the workspace tree so descendants can exchange live session messages. */
export type RealtimeProps = {
  ws: WebSocket | null;
  sendMessage: (message: unknown) => void;
};

/** Everything the project workspace shell and its regions need from the route: the realtime connection plus the current viewport mode and the router's navigate function. */
export type ProjectWorkspaceShellProps = RealtimeProps & {
  isMobile: boolean;
  navigate: NavigateFunction;
};

//----------------- PROVIDER AUTHENTICATION ------------

/** Sign-in state of one LLM provider CLI - whether it is authenticated, the account email and method, plus in-flight loading and error state - polled by the provider-auth module and rendered by the settings and onboarding account views. */
export type ProviderAuthStatus = {
  authenticated: boolean;
  email: string | null;
  method: string | null;
  error: string | null;
  loading: boolean;
};

/** The authentication state of every CLI provider at once, keyed by LLMProvider, so onboarding and settings can render each provider's connected, loading and error state from one object returned by useProviderAuthStatus. */
export type ProviderAuthStatusMap = Record<LLMProvider, ProviderAuthStatus>;

//----------------- TRANSCRIPT EXPORT SEAM ------------

/**
 * The chat module's export, published into the shared seam so the workspace
 * header's overflow menu can run one without either module importing the other.
 *
 * The action carries both the data the export needs and the download itself, so
 * the menu never touches chat's exporter — it only knows that a conversation is
 * registered and calls `runExport` with a format.
 */
export type TranscriptExportAction = {
  /** The conversation as chat holds it — the tail, when the transcript is paged. */
  messages: ChatMessage[];
  /** The title the file is named and headed with; absent falls back to a generic one at run time. */
  sessionTitle?: string;
  /** The provider the transcript belongs to, recorded in the export. */
  provider: LLMProvider | string;
  /** The project the session belongs to, used by the HTML export's context header. */
  selectedProject?: Project | null;
  /** Builds the diff lines the Markdown and HTML exports embed. */
  createDiff: (oldStr: string, newStr: string) => DiffLine[];
  /** Loads the rest of a paged transcript before export; omitted when the whole conversation is already held. */
  onLoadFullTranscript?: () => Promise<ChatMessage[]>;
  /** Runs one export end to end — loading the full transcript, building it and downloading it. */
  runExport: (format: 'html' | 'markdown' | 'json') => Promise<void>;
};

/**
 * What the header menu reads from the seam: whether chat has registered an
 * export for the open conversation, and how to reach the latest one.
 */
export type TranscriptExportRegistration = {
  /** True once a conversation with messages is registered; the menu hides its export group until then. */
  available: boolean;
  /** Reads the latest registered export at the moment the menu runs one. */
  getAction: () => TranscriptExportAction | null;
};

//----------------- SHELL ------------

/** Handle returned when touch text-selection is installed on an xterm terminal; call updateHandles after the terminal reflows and dispose when tearing the terminal down. */
export type MobileTerminalSelectionManager = {
  dispose: () => void;
  updateHandles: () => void;
};

//----------------- ARCHITECTURE REFRESH ------------

/**
 * The lifecycle state of one project's manual ArchGuard re-analysis, as the
 * architecture tab reads it.
 *
 * The client's copy of the server's declaration: `idle` means no refresh has
 * been started in this server process, `running` is the single in-flight job,
 * and `succeeded`/`failed` stay readable until the next start.
 */
export type ArchitectureRefreshState = 'idle' | 'running' | 'succeeded' | 'failed';

/**
 * Where a running refresh is inside its lifetime.
 *
 * `preparing` resolves the CLI and reads the scopes, `analyzing` is the child's
 * lifetime, and `installing` is the atomic swap of the staged directory. The
 * two terminal stages mirror {@link ArchitectureRefreshState}.
 */
export type ArchitectureRefreshStage =
  | 'idle'
  | 'preparing'
  | 'analyzing'
  | 'installing'
  | 'succeeded'
  | 'failed';

/**
 * The status document `GET /api/architecture/refresh/status` answers and
 * `POST /api/architecture/refresh` carries inside its 202 body.
 *
 * `jobId` is null only in the `idle` reading; `elapsedMs` is the server's own
 * duration so a client with a skewed clock still shows the honest reading;
 * `stderrTail` is bounded server-side and `error` is non-null exactly on failure.
 */
export type ArchitectureRefreshStatus = {
  state: ArchitectureRefreshState;
  jobId: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  stage: ArchitectureRefreshStage;
  elapsedMs: number;
  exitCode: number | null;
  stderrTail: readonly string[];
  error: string | null;
};

/**
 * The `POST /api/architecture/refresh` answer: the job this caller now owns or
 * joined.
 *
 * `coalesced` is true when a running job for the same project root was returned
 * instead of a second analysis being spawned; `status` is its current reading.
 */
export type ArchitectureRefreshStartResult = {
  jobId: string;
  coalesced: boolean;
  status: ArchitectureRefreshStatus;
};

//----------------- INJECTABLE CLOCK ------------

/**
 * The timer and wall-clock surface a React-free controller takes through its
 * dependency seam.
 *
 * Tests inject a fake with the same five members instead of waiting on real
 * timers, which is what makes the controller's scheduling order assertable. The
 * browser default is `defaultClock` in `@/shared/utils`.
 */
export type Clock = {
  setTimeout: (callback: () => void, milliseconds: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  setInterval: (callback: () => void, milliseconds: number) => unknown;
  clearInterval: (handle: unknown) => void;
  now: () => number;
};
