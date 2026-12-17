/**
 * Remote-access connector coordinator (M2 server surface).
 *
 * One process-local state machine behind the four `/api/remote-access/*`
 * endpoints the Settings tab calls. `connect` starts the Device Flow and keeps
 * the authorization codes for the already-open `poll`s; the flow's background
 * loop persists the credentials through the 0600 store, and then a ConnectorSession
 * owns cloudflared + heartbeat. `createConnectorSession` routes every heartbeat
 * answer through `createCloudLifecycle`, so `active` starts the tunnel,
 * `suspended` stops it without touching credentials, and `revoked` stops it and
 * makes the stored credentials unreadable.
 *
 * Nothing in a snapshot can carry a secret: the tunnel token and instance secret
 * never leave the credential store or a redacted log line.
 *
 * Hub switching (gap-remote-access-hub-url-config): the wiring is replaceable.
 * `setHubUrl` is legal only while `disconnected` — it disconnects/revokes the old
 * hub state, clears the 0600 credentials, rebuilds the connector client against
 * the new base and stays disconnected, so the next device flow enrolls on the
 * new hub instead of reusing credentials minted by the old one.
 *
 * Leaf discipline: only node builtins, `server/shared/**` and this package.
 */
import { hostname } from 'node:os';

import { AppError } from '@/shared/utils.js';

import { DEFAULT_PITLANE_BASE_URL, normalizePitlaneHubUrl } from './hub-url.js';
import { describeDeviceFlowError } from './device-flow.service.js';
import { redactHeartbeatSecrets } from './heartbeat.service.js';
import { createConnectorSession } from './remote-access.session.js';
import { CLOUDFLARED_PINNED_VERSION } from './cloudflared-binary.service.js';
import type { CloudflaredRunState } from './cloudflared-manager.service.js';
import type { DeviceAuthorization } from './connector-contract.types.js';
import type { StoredConnectorCredentials } from './cloud-credentials.store.js';
import type { ResolvedRemoteAccessHub } from './remote-access.settings.js';
import type {
  ConnectorSession,
  RemoteAccessAuthorization,
  RemoteAccessHubConfig,
  RemoteAccessService,
  RemoteAccessServiceOptions,
  RemoteAccessSnapshot,
  RemoteAccessStatus,
} from './remote-access.types.js';

/** The UI's vocabulary: a running process is "online"; everything else is its state name. */
function viewState(state: CloudflaredRunState): string {
  return state === 'running' ? 'online' : state;
}

export function createRemoteAccessService(options: RemoteAccessServiceOptions): RemoteAccessService {
  let wiring = options.wiring;
  let hub: ResolvedRemoteAccessHub | null = options.hub ?? null;
  const now = options.now ?? (() => new Date());
  const emit = options.logger ?? (() => {});

  let phase: RemoteAccessStatus = 'disconnected';
  let lastError: string | null = null;
  let session: ConnectorSession | null = null;
  let generation = 0;
  let started: Promise<void> | null = null;
  let connectPromise: Promise<RemoteAccessAuthorization> | null = null;
  let cancelPendingConnect: ((error: unknown) => void) | null = null;

  function redact(text: string, stored?: StoredConnectorCredentials): string {
    return redactHeartbeatSecrets(
      text,
      stored ? [stored.tunnelToken, stored.instanceSecret] : [],
    );
  }

  function snapshot(): RemoteAccessSnapshot {
    const tunnel = session?.tunnel.getState();
    return {
      status: phase,
      publicUrl: session?.credentials.publicOrigin ?? null,
      qrCodeDataUrl: null,
      cloudflaredState: tunnel ? viewState(tunnel.state) : null,
      cloudflaredVersion: session ? CLOUDFLARED_PINNED_VERSION : null,
      lastError,
    };
  }

  /** Credentials are on disk: build the session, then let heartbeats drive it. */
  function beginSession(stored: StoredConnectorCredentials): void {
    const next = createConnectorSession({
      wiring,
      credentials: stored,
      ...(options.createTunnel ? { createTunnel: options.createTunnel } : {}),
      ...(options.version ? { version: options.version } : {}),
      logger: emit,
      now,
      ...(options.heartbeat ? { heartbeat: options.heartbeat } : {}),
      onStatus: (status) => {
        if (status !== 'revoked') return;
        phase = 'revoked';
        emit({ type: 'revoked', at: now().toISOString() });
      },
    });
    session = next;
    if (next.tunnelError) lastError = next.tunnelError;
    phase = 'connected';
    next.heartbeat.start();
  }

  async function rehydrate(): Promise<void> {
    try {
      const stored = await wiring.store.load();
      if (stored && session === null) beginSession(stored);
    } catch (error) {
      lastError = redact(error instanceof Error ? error.message : String(error));
    }
  }

  function ensureStarted(): Promise<void> {
    started ??= rehydrate();
    return started;
  }

  function failFlow(error: unknown, flowGeneration: number): void {
    if (generation !== flowGeneration) return;
    const message = redact(describeDeviceFlowError(error));
    const code = error instanceof Error && 'code' in error ? String(error.code) : 'device_flow_failed';
    phase = code === 'revoked' ? 'revoked' : 'disconnected';
    lastError = message;
    emit({ type: 'flow-error', at: now().toISOString(), code, message });
  }

  async function startConnect(): Promise<RemoteAccessAuthorization> {
    const flowGeneration = ++generation;
    phase = 'pending';
    lastError = null;
    const authorized = new Promise<DeviceAuthorization>((resolve, reject) => {
      cancelPendingConnect = reject;
      const flow = wiring.startDeviceFlow(
        { instanceName: options.instanceName ?? hostname() },
        {
          onAuthorization: (next) => {
            if (generation !== flowGeneration) return;
            resolve(next);
          },
          onStatus: () => {
            if (generation === flowGeneration && phase !== 'revoked') phase = 'pending';
          },
        },
      );
      flow.then((stored) => {
        if (generation !== flowGeneration) return;
        beginSession(stored);
      }).catch((error: unknown) => {
        failFlow(error, flowGeneration);
        reject(error);
      });
    });
    try {
      const next = await authorized;
      return {
        userCode: next.userCode,
        verificationUri: next.verificationUri,
        ...(next.verificationUriComplete ? { verificationUriComplete: next.verificationUriComplete } : {}),
        intervalSeconds: next.interval,
        expiresInSeconds: next.expiresIn,
      };
    } catch {
      throw new AppError(lastError ?? 'The device authorization could not be started.', {
        code: 'DEVICE_FLOW_FAILED',
        statusCode: 502,
      });
    } finally {
      cancelPendingConnect = null;
    }
  }

  async function disconnect(): Promise<RemoteAccessSnapshot> {
    await ensureStarted();
    generation += 1;
    const cancelled = cancelPendingConnect;
    cancelPendingConnect = null;
    cancelled?.(new AppError('Remote access was disconnected while authorization was pending.', {
      code: 'DEVICE_FLOW_CANCELLED',
      statusCode: 409,
    }));
    const current = session;
    session = null;
    phase = 'disconnected';
    lastError = null;
    if (current) {
      current.heartbeat.stop();
      try {
        await current.tunnel.stop();
      } catch (error) {
        lastError = redact(error instanceof Error ? error.message : String(error), current.credentials);
        emit({ type: 'tunnel-error', at: now().toISOString(), message: lastError });
      }
      try {
        await wiring.client.disconnect(current.credentials.instanceId, current.credentials.instanceSecret, 'user_requested');
      } catch {
        // Best effort: the hub may already have removed the instance.
      }
    }
    try {
      await wiring.store.clear();
    } catch (error) {
      lastError = redact(error instanceof Error ? error.message : String(error), current?.credentials);
    }
    return snapshot();
  }

  /** The effective hub reading; a service without one derives a default-only view. */
  function currentHub(): RemoteAccessHubConfig {
    if (hub) {
      return {
        hubUrl: hub.hubUrl,
        hubOrigin: hub.hubOrigin,
        source: hub.source,
        editable: hub.editable,
        defaultHubUrl: hub.defaultHubUrl,
        savedHubUrl: hub.savedHubUrl,
      };
    }
    let hubOrigin = '';
    try {
      hubOrigin = new URL(wiring.baseUrl).origin;
    } catch {
      hubOrigin = '';
    }
    return {
      hubUrl: wiring.baseUrl,
      hubOrigin,
      source: 'default',
      editable: true,
      defaultHubUrl: DEFAULT_PITLANE_BASE_URL,
      savedHubUrl: null,
    };
  }

  async function setHubUrl(rawHubUrl: string): Promise<RemoteAccessHubConfig> {
    let normalized: ReturnType<typeof normalizePitlaneHubUrl>;
    try {
      normalized = normalizePitlaneHubUrl(rawHubUrl);
    } catch (error) {
      throw new AppError(error instanceof Error ? error.message : String(error), {
        code: 'INVALID_HUB_URL',
        statusCode: 400,
      });
    }
    const current = currentHub();
    if (current.source === 'env') {
      throw new AppError('The Pitlane hub URL is managed by PITLANE_BASE_URL on this deployment.', {
        code: 'HUB_URL_MANAGED_BY_ENV',
        statusCode: 409,
      });
    }
    await ensureStarted();
    if (phase !== 'disconnected') {
      throw new AppError('Disconnect remote access before switching hubs.', {
        code: 'REMOTE_ACCESS_DISCONNECT_FIRST',
        statusCode: 409,
      });
    }
    if (!options.createWiring) {
      throw new AppError('Remote access cannot be reconfigured in this process.', {
        code: 'REMOTE_ACCESS_CONFIG_UNAVAILABLE',
        statusCode: 500,
      });
    }
    // Disconnect/revoke on the OLD hub and clear its local credentials before the
    // new client exists, so nothing minted by the old hub can be replayed.
    await disconnect();
    wiring = options.createWiring(normalized.hubUrl);
    const isDefault = normalized.hubUrl === current.defaultHubUrl;
    hub = {
      hubUrl: normalized.hubUrl,
      hubOrigin: normalized.hubOrigin,
      source: isDefault ? 'default' : 'setting',
      editable: true,
      defaultHubUrl: current.defaultHubUrl,
      savedHubUrl: isDefault ? null : normalized.hubUrl,
      problems: [],
    };
    return currentHub();
  }

  return {
    start: ensureStarted,
    async status() {
      await ensureStarted();
      return snapshot();
    },
    connect() {
      if (phase === 'connected') {
        return Promise.reject(new AppError('Remote access is already connected.', {
          code: 'REMOTE_ACCESS_ALREADY_CONNECTED',
          statusCode: 409,
        }));
      }
      if (connectPromise) return connectPromise;
      connectPromise = (async () => {
        await ensureStarted();
        // A hub-side revoke leaves the old credentials on disk and the local
        // phase at `revoked`. Clear that session before starting a new Device
        // Flow, otherwise a restart while the new flow is pending rehydrates
        // the revoked instance and the UI falls back to `revoked` again.
        if (phase === 'revoked') await disconnect();
        return startConnect();
      })().finally(() => {
        connectPromise = null;
      });
      return connectPromise;
    },
    async poll() {
      await ensureStarted();
      return snapshot();
    },
    disconnect,
    async readCredentials() {
      await ensureStarted();
      return session ? session.lifecycle.readCredentials() : null;
    },
    async config() {
      await ensureStarted();
      return currentHub();
    },
    setHubUrl,
  };
}
