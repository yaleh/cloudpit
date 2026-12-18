/**
 * One enrolled connector session: cloudflared + lifecycle + heartbeat (M2).
 *
 * `beginSession` in the coordinator is a state transition; the object graph it
 * switches on is built here, so the three-arm lifecycle wiring AC4 reads lives
 * in one place: every heartbeat answer goes through `createCloudLifecycle`
 * (`active` start, `suspended` stop, `revoked` stop + credentials refused), and
 * the tunnel is the pinned-binary cloudflared manager unless a test seam
 * replaces it. A missing/broken cloudflared binary is a degraded session, not a
 * crash: the coordinator keeps the heartbeat so the hub still sees the instance.
 */
import { hostname } from 'node:os';

import { createCloudLifecycle } from './cloudflared/cloud-lifecycle.service.js';
import { CLOUDFLARED_PINNED_VERSION, resolveCloudflaredBinary } from './cloudflared/cloudflared-binary.service.js';
import { createCloudflaredManager, type CloudflaredRunState } from './cloudflared/cloudflared-manager.service.js';
import { createHeartbeatService, redactHeartbeatSecrets, type HeartbeatReadings, type HeartbeatServiceOptions } from './heartbeat.service.js';
import type { CloudWiring } from './cloud-wiring.service.js';
import type { StoredConnectorCredentials } from './contract/cloud-credentials.store.js';
import type {
  ConnectorSession,
  RemoteAccessLogEvent,
  RemoteAccessTunnel,
} from './remote-access.types.js';

export type CreateConnectorSessionOptions = {
  wiring: Pick<CloudWiring, 'baseUrl' | 'client' | 'store'>;
  credentials: StoredConnectorCredentials;
  createTunnel?: (credentials: StoredConnectorCredentials) => RemoteAccessTunnel;
  version?: string;
  logger?: (event: RemoteAccessLogEvent) => void;
  now?: () => Date;
  heartbeat?: Pick<HeartbeatServiceOptions, 'setTimeoutImpl' | 'clearTimeoutImpl' | 'random' | 'now'>;
  /** Called after the lifecycle applied the status (the caller owns the phase). */
  onStatus?: (status: 'active' | 'suspended' | 'revoked') => void;
};

function failedTunnel(message: string): RemoteAccessTunnel {
  return {
    start(): void {},
    async stop(): Promise<void> {},
    getState() {
      return { state: 'stopped', pid: null, lastError: message };
    },
  };
}

function defaultTunnel(
  wiring: Pick<CloudWiring, 'baseUrl'>,
  credentials: StoredConnectorCredentials,
): RemoteAccessTunnel {
  const binary = resolveCloudflaredBinary();
  return createCloudflaredManager({
    binaryPath: binary.path,
    tunnelToken: credentials.tunnelToken,
    instanceId: credentials.instanceId,
    instanceSecret: credentials.instanceSecret,
    connectorBaseUrl: wiring.baseUrl,
  });
}

function heartbeatState(state: CloudflaredRunState): HeartbeatReadings['cloudflared']['state'] {
  switch (state) {
    case 'running':
      return 'connected';
    case 'starting':
    case 'restarting':
      return 'connecting';
    default:
      return 'disconnected';
  }
}

export function createConnectorSession(options: CreateConnectorSessionOptions): ConnectorSession {
  const { wiring, credentials } = options;
  const emit = options.logger ?? (() => {});
  const now = options.now ?? (() => new Date());

  let tunnelError: string | null = null;
  let tunnel: RemoteAccessTunnel;
  try {
    tunnel = (options.createTunnel ?? ((next) => defaultTunnel(wiring, next)))(credentials);
  } catch (error) {
    tunnelError = redactHeartbeatSecrets(
      error instanceof Error ? error.message : String(error),
      [credentials.tunnelToken, credentials.instanceSecret],
    );
    emit({ type: 'tunnel-error', at: now().toISOString(), message: tunnelError });
    tunnel = failedTunnel(tunnelError);
  }

  const lifecycle = createCloudLifecycle({ tunnel, credentials: wiring.store });
  const heartbeat = createHeartbeatService({
    ...(options.heartbeat ?? {}),
    client: wiring.client,
    instanceId: credentials.instanceId,
    instanceSecret: credentials.instanceSecret,
    read: () => {
      const state = tunnel.getState();
      return {
        cloudflared: {
          state: heartbeatState(state.state),
          version: CLOUDFLARED_PINNED_VERSION,
          ...(typeof state.pid === 'number' ? { pid: state.pid } : {}),
          ...(state.lastError ? { lastError: state.lastError } : {}),
        },
        version: options.version ?? process.env.CLOUDPIT_VERSION ?? 'dev',
        hostname: hostname(),
        publicOrigin: credentials.publicOrigin,
      };
    },
    secrets: [credentials.tunnelToken],
    onStatus: async (status) => {
      await lifecycle.applyStatus(status);
      options.onStatus?.(status);
    },
  });

  return { credentials, tunnel, lifecycle, heartbeat, tunnelError };
}
