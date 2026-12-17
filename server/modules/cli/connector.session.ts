/**
 * Connector session runtime: tunnel handle + lifecycle + heartbeat + signals.
 *
 * One heartbeat answer flows through `createCloudLifecycle`: active starts the
 * cloudflared handle, suspended stops it while credentials remain loadable,
 * revoked stops it, refuses further credential use and ends the foreground run.
 */
import { hostname } from 'node:os';

import type { CliOutput } from '@/shared/types.js';

import {
  createCloudLifecycle,
  createHeartbeatService,
  redactHeartbeatSecrets,
  type CloudLifecycle,
  type CloudWiring,
  type CloudWiringOptions,
  type CloudflaredManager,
  type CloudflaredManagerOptions,
  type HeartbeatService,
  type HeartbeatServiceOptions,
  type ResolvedCloudflaredBinary,
  type StoredConnectorCredentials,
} from '../cloud/index.js';

import type { ConnectorReleaseIdentity, ResolvedConnectorConfig } from './connector.config.js';
import { createTunnelHandle, defaultSignals, heartbeatTunnelState } from './connector.tunnel.js';

export type ConnectorCommandDependencies = {
  output: CliOutput;
  environment?: Readonly<Record<string, string | undefined>>;
  version?: string;
  applicationRoot?: string;
  readReleaseIdentity?: () => ConnectorReleaseIdentity;
  createWiring?: (options: CloudWiringOptions) => CloudWiring;
  resolveBinary?: (config: ResolvedConnectorConfig) => ResolvedCloudflaredBinary;
  createTunnel?: (options: CloudflaredManagerOptions) => CloudflaredManager;
  onSignals?: (handler: (signal: NodeJS.Signals) => void) => () => void;
  sleep?: (milliseconds: number) => Promise<void>;
  heartbeat?: Pick<HeartbeatServiceOptions, 'setTimeoutImpl' | 'clearTimeoutImpl' | 'random' | 'now'>;
  hostname?: string;
  /** Test seam: observes the constructed lifecycle/heartbeat session. */
  onSession?: (session: { lifecycle: CloudLifecycle; heartbeat: HeartbeatService }) => void;
};

export function runConnectorSession(options: {
  dependencies: ConnectorCommandDependencies;
  wiring: CloudWiring;
  stored: StoredConnectorCredentials;
  binary: ResolvedCloudflaredBinary;
  clientVersion: string;
}): Promise<number> {
  const { dependencies, wiring, stored, binary, clientVersion } = options;
  const output = dependencies.output;
  const secrets = [stored.tunnelToken, stored.instanceSecret];
  const redact = (text: string): string => redactHeartbeatSecrets(text, secrets);

  const tunnel = createTunnelHandle({
    ...(dependencies.createTunnel ? { createTunnel: dependencies.createTunnel } : {}),
    binary,
    credentials: stored,
    connectorBaseUrl: wiring.baseUrl,
    onOutput: (stream, line) => {
      const text = `[cloudflared:${stream}] ${line}`;
      if (stream === 'stderr') output.error(text);
      else output.log(text);
    },
  });

  const lifecycle = createCloudLifecycle({
    tunnel,
    credentials: wiring.store,
    logger: (event) => {
      if (event.type === 'transition') {
        output.log(`connector: lifecycle ${String(event.from)} -> ${event.to}`);
      } else if (event.type === 'tunnel') {
        output.log(`connector: tunnel ${event.action}`);
      } else {
        output.log('connector: credentials refused after revocation');
      }
    },
  });

  let resolveFinished: ((code: number) => void) | null = null;
  const finished = new Promise<number>((resolve) => {
    resolveFinished = resolve;
  });
  let detachSignals: (() => void) | null = null;
  let keepAlive: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;

  async function shutdown(code: number, reason: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    output.log(`connector: stopping (${reason})`);
    heartbeat.stop();
    try {
      await tunnel.stop();
    } catch (error) {
      output.error(`connector: stop failed: ${redact(error instanceof Error ? error.message : String(error))}`);
    }
    detachSignals?.();
    if (keepAlive !== null) clearInterval(keepAlive);
    resolveFinished?.(code);
  }

  const heartbeat = createHeartbeatService({
    ...(dependencies.heartbeat ?? {}),
    client: wiring.client,
    instanceId: stored.instanceId,
    instanceSecret: stored.instanceSecret,
    secrets: [stored.tunnelToken],
    read: () => {
      const snapshot = tunnel.getState();
      return {
        cloudflared: {
          state: heartbeatTunnelState(snapshot.state),
          version: binary.version,
          ...(typeof snapshot.pid === 'number' ? { pid: snapshot.pid } : {}),
          ...(snapshot.lastError ? { lastError: redact(snapshot.lastError) } : {}),
        },
        version: clientVersion,
        hostname: dependencies.hostname ?? hostname(),
        publicOrigin: stored.publicOrigin,
      };
    },
    logger: (event) => {
      if (event.type === 'sent') {
        output.log(`connector: heartbeat ${event.status} (next in ${event.nextHeartbeatSeconds}s)`);
      } else if (event.type === 'retry') {
        output.log(`connector: heartbeat retry attempt=${event.attempt} code=${event.code} status=${String(event.status)}`);
      } else {
        output.log('connector: heartbeat revoked');
      }
    },
    onStatus: async (status) => {
      await lifecycle.applyStatus(status);
      if (status === 'revoked') await shutdown(0, 'revoked');
    },
  });

  detachSignals = (dependencies.onSignals ?? defaultSignals)((signal) => {
    void shutdown(0, signal);
  });
  dependencies.onSession?.({ lifecycle, heartbeat });
  keepAlive = setInterval(() => {}, 60_000);
  heartbeat.start();
  return finished;
}
