/**
 * cloudflared process manager (M2-2).
 *
 * The tunnel token never reaches argv: it goes to the child through `TUNNEL_TOKEN`,
 * or the child is pointed at a credentials file by path. Captured output and
 * disconnect errors are redacted before storage. Crashes restart with bounded,
 * jittered backoff. `stop()` is idempotent, terminates the child first, then sends
 * the bounded best-effort shutdown report, so a slow `/disconnect` never blocks.
 * Leaf module: node builtins and `cloudflared-disconnect.service.ts` only.
 */
import { spawn, type ChildProcess } from 'node:child_process';

import {
  createCloudflaredDisconnect,
  redactCloudflaredSecrets,
  type CloudflaredDisconnectResult,
} from './cloudflared-disconnect.service.js';

export const CLOUDFLARED_TOKEN_ENV = 'TUNNEL_TOKEN';
export type CloudflaredRunState = 'stopped' | 'starting' | 'running' | 'restarting' | 'stopping';
export type CloudflaredLogStream = 'stdout' | 'stderr' | 'system';
export type CloudflaredLogLine = { readonly stream: CloudflaredLogStream; readonly line: string; readonly at: number };
export type CloudflaredRestartPolicy = {
  initialDelayMs: number;
  maxDelayMs: number;
  factor: number;
  jitterRatio: number;
};
export type CloudflaredManagerSnapshot = {
  readonly state: CloudflaredRunState;
  readonly pid: number | null;
  readonly restarts: number;
  readonly lastError: string | null;
  readonly lastDisconnect: CloudflaredDisconnectResult | null;
};
export type CloudflaredManager = {
  start(): void;
  stop(): Promise<void>;
  getState(): CloudflaredManagerSnapshot;
  getLogs(): readonly CloudflaredLogLine[];
};
export type CloudflaredManagerOptions = {
  /** Required: the SHA-256-verified path from `resolveCloudflaredBinary`. */
  binaryPath: string;
  /** Secret goes to the child through `TUNNEL_TOKEN`, never argv. */
  tunnelToken?: string;
  /** Alternative to `tunnelToken`; only the path is passed in argv. */
  credentialsFile?: string;
  instanceId?: string;
  instanceSecret?: string;
  connectorBaseUrl?: string;
  /** Test seam: replaces the built-in best-effort disconnect request. */
  disconnect?: () => Promise<CloudflaredDisconnectResult>;
  fetchImpl?: typeof fetch;
  disconnectTimeoutMs?: number;
  stopTimeoutMs?: number;
  restart?: Partial<CloudflaredRestartPolicy>;
  random?: () => number;
  maxLogLines?: number;
  now?: () => number;
  logger?: (line: CloudflaredLogLine) => void;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
};
export function createCloudflaredManager(options: CloudflaredManagerOptions): CloudflaredManager {
  if (!options.binaryPath) {
    throw new Error('cloudflared manager needs the resolved binary path');
  }
  if (!options.tunnelToken && !options.credentialsFile) {
    throw new Error(
      'cloudflared manager needs a tunnelToken (env) or a credentialsFile (path); neither may be passed through argv',
    );
  }
  const secrets = [options.tunnelToken, options.instanceSecret].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  const restart: CloudflaredRestartPolicy = {
    initialDelayMs: 500,
    maxDelayMs: 30_000,
    factor: 2,
    jitterRatio: 0.2,
    ...options.restart,
  };
  const stopTimeoutMs = options.stopTimeoutMs ?? 5000;
  const maxLogLines = options.maxLogLines ?? 200;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const spawnImpl = options.spawnImpl ?? spawn;
  const logs: CloudflaredLogLine[] = [];
  let state: CloudflaredRunState = 'stopped';
  let child: ChildProcess | null = null;
  let restarts = 0;
  let lastError: string | null = null;
  let lastDisconnect: CloudflaredDisconnectResult | null = null;
  let startRequested = false;
  let stopRequested = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let stopPromise: Promise<void> | null = null;
  let stoppedOnce = false;
  let disconnectAttempted = false;
  const disconnect =
    options.disconnect ??
    (options.connectorBaseUrl && options.instanceId && options.instanceSecret
      ? createCloudflaredDisconnect({
          baseUrl: options.connectorBaseUrl,
          instanceId: options.instanceId,
          instanceSecret: options.instanceSecret,
          timeoutMs: options.disconnectTimeoutMs,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        })
      : null);

  function record(stream: CloudflaredLogStream, raw: string): void {
    if (raw.trim() === '') return;
    const entry: CloudflaredLogLine = { stream, line: redactCloudflaredSecrets(raw, secrets), at: now() };
    logs.push(entry);
    if (logs.length > maxLogLines) logs.splice(0, logs.length - maxLogLines);
    options.logger?.(entry);
  }

  function capture(stream: CloudflaredLogStream, chunk: Buffer | string): void {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) record(stream, line);
  }

  function spawnChild(): void {
    if (!startRequested || stopRequested) return;
    const args = ['--no-autoupdate', 'tunnel'];
    if (options.credentialsFile) args.push('--credentials-file', options.credentialsFile);
    args.push('run');
    const env: NodeJS.ProcessEnv = {
      ...(options.env ?? process.env),
      ...(options.tunnelToken ? { [CLOUDFLARED_TOKEN_ENV]: options.tunnelToken } : {}),
    };
    state = 'starting';
    const spawned = spawnImpl(options.binaryPath, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = spawned;
    if (spawned.pid !== undefined) {
      state = 'running';
      record('system', `cloudflared started pid=${spawned.pid}`);
    }
    spawned.stdout?.on('data', (chunk: Buffer) => capture('stdout', chunk));
    spawned.stderr?.on('data', (chunk: Buffer) => capture('stderr', chunk));
    spawned.on('error', (error) => {
      if (child !== spawned) return;
      lastError = redactCloudflaredSecrets(error.message, secrets);
      record('system', `cloudflared failed to start: ${lastError}`);
    });
    spawned.on('exit', (code, signal) => {
      if (child !== spawned) return;
      child = null;
      if (stopRequested) {
        state = 'stopped';
        return;
      }
      restarts += 1;
      const backoff = Math.min(
        restart.maxDelayMs,
        restart.initialDelayMs * restart.factor ** Math.max(0, restarts - 1),
      );
      const delay = Math.round(backoff + backoff * restart.jitterRatio * random());
      lastError = `cloudflared exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`;
      record('system', `${lastError}; restart #${restarts} in ${delay} ms`);
      state = 'restarting';
      restartTimer = setTimeout(() => {
        restartTimer = null;
        spawnChild();
      }, delay);
      restartTimer.unref?.();
    });
  }

  function terminate(target: ChildProcess, timeoutMs: number): Promise<void> {
    if (target.exitCode !== null || target.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(killTimer);
        clearTimeout(forceTimer);
        resolve();
      };
      target.once('exit', finish);
      const killTimer = setTimeout(() => {
        try {
          target.kill('SIGKILL');
        } catch {
          finish();
        }
      }, timeoutMs);
      const forceTimer = setTimeout(finish, timeoutMs * 2);
      killTimer.unref?.();
      forceTimer.unref?.();
      try {
        target.kill('SIGTERM');
      } catch {
        finish();
      }
    });
  }

  function start(): void {
    if (startRequested) return;
    startRequested = true;
    stopRequested = false;
    spawnChild();
  }

  function stop(): Promise<void> {
    if (stopPromise) return stopPromise;
    if (stoppedOnce) return Promise.resolve();
    stopPromise = (async () => {
      stopRequested = true;
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      const runningChild = child;
      if (runningChild) {
        state = 'stopping';
        await terminate(runningChild, stopTimeoutMs);
        if (child === runningChild) child = null;
      }
      state = 'stopped';
      stoppedOnce = true;
      record('system', 'cloudflared stopped');
      if (startRequested && !disconnectAttempted && disconnect) {
        disconnectAttempted = true;
        const result = await disconnect();
        lastDisconnect = {
          ...result,
          error: result.error === null ? null : redactCloudflaredSecrets(result.error, secrets),
        };
        record(
          'system',
          lastDisconnect.ok
            ? `disconnect reported status=${lastDisconnect.status}`
            : `disconnect best-effort failed: ${lastDisconnect.error ?? 'unknown'}`,
        );
      }
    })().finally(() => {
      stopPromise = null;
    });
    return stopPromise;
  }

  return {
    start,
    stop,
    getState: () => ({ state, pid: child?.pid ?? null, restarts, lastError, lastDisconnect }),
    getLogs: () => logs.slice(),
  };
}
