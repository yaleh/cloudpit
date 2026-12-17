/**
 * Tunnel helpers for the connector CLI: pinned-binary resolution, the
 * restartable cloudflared handle, heartbeat state mapping and process signals.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  CLOUDFLARED_BINARY_PINS,
  CLOUDFLARED_PINNED_VERSION,
  CloudflaredBinaryError,
  createCloudflaredManager,
  resolveCloudflaredBinary,
  type CloudTunnel,
  type CloudflaredLogStream,
  type CloudflaredManager,
  type CloudflaredManagerOptions,
  type CloudflaredManagerSnapshot,
  type CloudflaredRunState,
  type ResolvedCloudflaredBinary,
  type StoredConnectorCredentials,
} from '../cloud/index.js';

import { textOf, type ResolvedConnectorConfig } from './connector.config.js';

export type TunnelHandle = CloudTunnel & { getState(): CloudflaredManagerSnapshot };

export const STOPPED_SNAPSHOT: CloudflaredManagerSnapshot = {
  state: 'stopped',
  pid: null,
  restarts: 0,
  lastError: null,
  lastDisconnect: null,
};

export function defaultResolveBinary(config: ResolvedConnectorConfig): ResolvedCloudflaredBinary {
  if (!config.cloudflaredBinaryPath) return resolveCloudflaredBinary();
  const binaryPath = config.cloudflaredBinaryPath;
  const pin = CLOUDFLARED_BINARY_PINS.find(
    (entry) => entry.platform === process.platform
      && entry.arch === process.arch
      && entry.version === CLOUDFLARED_PINNED_VERSION,
  );
  if (!pin) {
    throw new CloudflaredBinaryError(
      'unsupported-platform',
      `No pinned cloudflared ${CLOUDFLARED_PINNED_VERSION} binary for platform=${process.platform} arch=${process.arch}.`,
    );
  }
  let bytes: Buffer;
  try {
    bytes = readFileSync(binaryPath);
  } catch (error) {
    throw new CloudflaredBinaryError(
      'binary-missing',
      `cloudflared binary is absent at ${binaryPath}: ${textOf(error)}`,
    );
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== pin.executableSha256) {
    throw new CloudflaredBinaryError(
      'checksum-mismatch',
      `Configured cloudflared binary ${binaryPath} checksum mismatch: expected ${pin.executableSha256}, got ${sha256}.`,
    );
  }
  return {
    path: binaryPath,
    version: pin.version,
    platform: pin.platform,
    arch: pin.arch,
    releaseAsset: pin.releaseAsset,
    sha256,
  };
}

export function heartbeatTunnelState(
  state: CloudflaredRunState,
): 'connected' | 'connecting' | 'disconnected' | 'error' {
  if (state === 'running') return 'connected';
  if (state === 'starting' || state === 'restarting') return 'connecting';
  return 'disconnected';
}

export function defaultSignals(handler: (signal: NodeJS.Signals) => void): () => void {
  const onSigterm = (): void => handler('SIGTERM');
  const onSigint = (): void => handler('SIGINT');
  process.on('SIGTERM', onSigterm);
  process.on('SIGINT', onSigint);
  return () => {
    process.off('SIGTERM', onSigterm);
    process.off('SIGINT', onSigint);
  };
}

/**
 * A restartable CloudTunnel over `createCloudflaredManager`. The manager is a
 * single-shot process owner, so a fresh manager is created after each stop;
 * that is what lets the lifecycle's suspended -> active -> revoked arms work.
 */
export function createTunnelHandle(options: {
  createTunnel?: (managerOptions: CloudflaredManagerOptions) => CloudflaredManager;
  binary: ResolvedCloudflaredBinary;
  credentials: StoredConnectorCredentials;
  connectorBaseUrl: string;
  onOutput: (stream: CloudflaredLogStream, line: string) => void;
}): TunnelHandle {
  const createTunnel = options.createTunnel ?? createCloudflaredManager;
  let activeManager: CloudflaredManager | null = null;
  return {
    start(): void {
      if (!activeManager) {
        activeManager = createTunnel({
          binaryPath: options.binary.path,
          tunnelToken: options.credentials.tunnelToken,
          instanceId: options.credentials.instanceId,
          instanceSecret: options.credentials.instanceSecret,
          connectorBaseUrl: options.connectorBaseUrl,
          logger: (entry) => options.onOutput(entry.stream, entry.line),
        });
      }
      activeManager.start();
    },
    async stop(): Promise<void> {
      const current = activeManager;
      activeManager = null;
      if (current) await current.stop();
    },
    getState(): CloudflaredManagerSnapshot {
      return activeManager ? activeManager.getState() : STOPPED_SNAPSHOT;
    },
  };
}
