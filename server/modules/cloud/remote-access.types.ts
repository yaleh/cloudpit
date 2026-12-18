/**
 * Public types for the remote-access server surface (M2).
 *
 * Split from the coordinator so the route module, the rain-session factory and
 * the Settings tab can name the same wire shapes without importing the state
 * machine. Nothing here is secret-bearing: the snapshot is the whitelisted view
 * model, and credentials are only ever named by the store's own type.
 */
import type { HeartbeatService, HeartbeatServiceOptions } from './heartbeat.service.js';
import type { CloudLifecycle } from './cloudflared/cloud-lifecycle.service.js';
import type { CloudWiring } from './cloud-wiring.service.js';
import type { CloudflaredRunState } from './cloudflared/cloudflared-manager.service.js';
import type { StoredConnectorCredentials } from './contract/cloud-credentials.store.js';
import type { ResolvedRemoteAccessHub } from './remote-access.settings.js';

export type RemoteAccessStatus = 'disconnected' | 'pending' | 'connected' | 'revoked';

/**
 * What `GET /api/remote-access/config` answers (and what the Settings tab shows).
 * The `problems` reading stays server-side: it names file/URL issues, never a secret.
 */
export type RemoteAccessHubConfig = Omit<ResolvedRemoteAccessHub, 'problems'>;


/** The safe view model the Settings tab renders; it has no secret-bearing field. */
export type RemoteAccessSnapshot = {
  status: RemoteAccessStatus;
  publicUrl?: string | null;
  qrCodeDataUrl?: string | null;
  cloudflaredState?: string | null;
  cloudflaredVersion?: string | null;
  lastError?: string | null;
};

/** What `POST /connect` answers: the codes the operator enters on the hub. */
export type RemoteAccessAuthorization = {
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  intervalSeconds?: number;
  expiresInSeconds?: number;
};

/** The part of the cloudflared manager the coordinator drives (M2-2 satisfies it). */
export type RemoteAccessTunnel = {
  start(): void;
  stop(): Promise<void>;
  getState(): { state: CloudflaredRunState; pid?: number | null; lastError?: string | null };
};

export type RemoteAccessLogEvent =
  | { type: 'flow-error'; at: string; code: string; message: string }
  | { type: 'tunnel-error'; at: string; message: string }
  | { type: 'revoked'; at: string };

export type RemoteAccessService = {
  /** Rehydrate stored credentials once; idempotent and safe to call without awaiting. */
  start(): Promise<void>;
  status(): Promise<RemoteAccessSnapshot>;
  connect(): Promise<RemoteAccessAuthorization>;
  poll(): Promise<RemoteAccessSnapshot>;
  disconnect(): Promise<RemoteAccessSnapshot>;
  /** `null` after revocation, even while the credential file still exists. */
  readCredentials(): Promise<StoredConnectorCredentials | null>;
  /** The effective hub address and its source (env lock / saved setting / default). */
  config(): Promise<RemoteAccessHubConfig>;
  /**
   * Rebuild the connector against a new hub. Allowed only while `disconnected`:
   * the old hub state is disconnected, the 0600 credential file cleared, and the
   * next device flow uses the new base. Persistence is the caller's job.
   */
  setHubUrl(hubUrl: string): Promise<RemoteAccessHubConfig>;
};

export type RemoteAccessServiceOptions = {
  wiring: Pick<CloudWiring, 'baseUrl' | 'client' | 'store' | 'startDeviceFlow'>;
  /** Rebuilds the wiring for `setHubUrl`; absent means the process cannot reconfigure. */
  createWiring?: (hubUrl: string) => Pick<CloudWiring, 'baseUrl' | 'client' | 'store' | 'startDeviceFlow'>;
  /** The resolved server-side hub reading; absent derives a default-only view from `wiring`. */
  hub?: ResolvedRemoteAccessHub;
  /** Test seam: replaces the pinned-binary + manager construction. */
  createTunnel?: (credentials: StoredConnectorCredentials) => RemoteAccessTunnel;
  instanceName?: string;
  version?: string;
  logger?: (event: RemoteAccessLogEvent) => void;
  now?: () => Date;
  /** Test seam: the heartbeat's timer/clock/random overrides. */
  heartbeat?: Pick<HeartbeatServiceOptions, 'setTimeoutImpl' | 'clearTimeoutImpl' | 'random' | 'now'>;
};

/** One enrolled instance: credentials plus the tunnel/lifecycle/heartbeat trio. */
export type ConnectorSession = {
  credentials: StoredConnectorCredentials;
  tunnel: RemoteAccessTunnel;
  lifecycle: CloudLifecycle;
  heartbeat: HeartbeatService;
  /** Set when the pinned binary or process manager could not be built. */
  tunnelError: string | null;
};
