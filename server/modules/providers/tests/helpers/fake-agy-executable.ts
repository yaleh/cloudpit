import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Test-side helper for the fake `agy` executable.
 *
 * Every child gets a throwaway HOME and a PATH that contains only the fake
 * `agy` plus the Node binary running the suite — never the machine's real
 * `~/.local/bin`, so the suite cannot accidentally drive a real agy install or
 * read `~/.gemini/antigravity-cli`. That isolation is part of the M0 contract:
 * the harness has to keep working on a host with no agy installed.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The measured CLI version all fixtures were captured against. */
export const MEASURED_AGY_VERSION = '1.5.25';

export const FAKE_AGY_SOURCE = path.join(HERE, '..', 'fixtures', 'fake-agy.mjs');

export interface FakeAgySandbox {
  /** Throwaway root; `bin/agy` lives here. */
  readonly dir: string;
  /** Throwaway HOME passed to every child. */
  readonly homeDir: string;
  /** Environment for spawning the fake by the name `agy`. */
  readonly env: NodeJS.ProcessEnv;
  dispose(): Promise<void>;
}

export interface FakeAgyRun {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CreateFakeAgySandboxOptions {
  /** Overrides what `agy --version` prints (negative arm of the version guard). */
  version?: string;
  /** Extra environment for children; HOME/PATH still point at the sandbox. */
  env?: NodeJS.ProcessEnv;
}

export const createFakeAgySandbox = async (
  options: CreateFakeAgySandboxOptions = {},
): Promise<FakeAgySandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-agy-'));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  await mkdir(binDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });

  const executable = path.join(binDir, 'agy');
  await copyFile(FAKE_AGY_SOURCE, executable);
  await chmod(executable, 0o755);

  const env: NodeJS.ProcessEnv = {
    ...options.env,
    HOME: homeDir,
    PATH: [binDir, path.dirname(process.execPath)].join(path.delimiter),
  };
  if (options.version !== undefined) {
    env.FAKE_AGY_VERSION = options.version;
  }

  return {
    dir,
    homeDir,
    env,
    dispose: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
};

/** Runs the fake `agy` synchronously (version reads and headless one-shots). */
export const runFakeAgy = (
  sandbox: FakeAgySandbox,
  args: readonly string[],
  options: { input?: string; timeoutMs?: number } = {},
): FakeAgyRun => {
  const result = spawnSync('agy', [...args], {
    cwd: sandbox.dir,
    env: sandbox.env,
    input: options.input,
    encoding: 'utf8',
    timeout: options.timeoutMs ?? 20_000,
  });
  return {
    status: result.status,
    signal: result.signal,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

export interface AcpFrame {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
  /** Any additional update field (`sessionUpdate`, `status`, `name`, …). */
  [key: string]: unknown;
}

export interface FakeAcpTransport {
  readonly child: ChildProcessWithoutNullStreams;
  /** Every frame (responses and notifications) the fake sent, in arrival order. */
  readonly frames: AcpFrame[];
  /** Every `session/update` notification, unwrapped to its `update` object. */
  readonly updates: AcpFrame[];
  request(method: string, params?: unknown, timeoutMs?: number): Promise<AcpFrame>;
  waitForUpdate(predicate: (update: AcpFrame) => boolean, timeoutMs?: number): Promise<AcpFrame>;
  stop(): Promise<void>;
}

/**
 * Spawns the fake `agy acp` and speaks the measured newline-delimited JSON-RPC
 * 2.0 protocol. `session/request_permission` is answered automatically with the
 * configured decision, because that is the client's role in the contract.
 */
export const spawnFakeAcpTransport = (
  sandbox: FakeAgySandbox,
  options: { permissionDecision?: 'allow' | 'deny' } = {},
): FakeAcpTransport => {
  const child = spawn('agy', ['acp'], {
    cwd: sandbox.dir,
    env: sandbox.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const frames: AcpFrame[] = [];
  const updates: AcpFrame[] = [];
  const pending = new Map<number | string, (frame: AcpFrame) => void>();
  const updateWaiters: Array<{
    token: object;
    predicate: (update: AcpFrame) => boolean;
    resolve: (update: AcpFrame) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];
  let nextRequestId = 1;
  let buffer = '';
  let exited = false;
  let exitResolve: (() => void) | undefined;
  const exitPromise = new Promise<void>((resolve) => {
    exitResolve = resolve;
  });

  const settleUpdateWaiters = (update: AcpFrame): void => {
    for (const waiter of [...updateWaiters]) {
      if (!waiter.predicate(update)) continue;
      updateWaiters.splice(updateWaiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve(update);
    }
  };

  const writeFrame = (frame: AcpFrame): void => {
    child.stdin.write(JSON.stringify(frame) + '\n');
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let frame: AcpFrame;
      try {
        frame = JSON.parse(line) as AcpFrame;
      } catch {
        continue;
      }
      frames.push(frame);

      if (frame.method === 'session/update') {
        const params = frame.params as { update?: AcpFrame } | undefined;
        if (params?.update) {
          updates.push(params.update);
          settleUpdateWaiters(params.update);
        }
        continue;
      }

      if (frame.method === 'session/request_permission') {
        writeFrame({
          jsonrpc: '2.0',
          id: frame.id ?? null,
          result: {
            outcome: { outcome: 'selected', optionId: options.permissionDecision ?? 'allow' },
          },
        });
        continue;
      }

      if (frame.id !== undefined && frame.id !== null && pending.has(frame.id)) {
        const resolve = pending.get(frame.id);
        pending.delete(frame.id);
        resolve?.(frame);
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', () => {});
  child.on('exit', () => {
    exited = true;
    exitResolve?.();
    for (const waiter of [...updateWaiters]) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('fake agy exited before the awaited session/update'));
    }
    updateWaiters.length = 0;
    for (const resolve of [...pending.values()]) {
      resolve({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'fake agy exited' } });
    }
    pending.clear();
  });

  const request = (method: string, params?: unknown, timeoutMs = 20_000): Promise<AcpFrame> => {
    const id = nextRequestId++;
    writeFrame({ jsonrpc: '2.0', id, method, params });
    return new Promise<AcpFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`fake agy did not answer ${method} within ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, (frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  };

  const waitForUpdate = (
    predicate: (update: AcpFrame) => boolean,
    timeoutMs = 20_000,
  ): Promise<AcpFrame> => {
    const existing = updates.find((update) => predicate(update));
    if (existing) return Promise.resolve(existing);
    return new Promise<AcpFrame>((resolvePromise, rejectPromise) => {
      const token = {};
      const timer = setTimeout(() => {
        const index = updateWaiters.findIndex((waiter) => waiter.token === token);
        if (index >= 0) updateWaiters.splice(index, 1);
        rejectPromise(new Error(`fake agy sent no matching session/update within ${timeoutMs}ms`));
      }, timeoutMs);
      updateWaiters.push({
        token,
        predicate,
        resolve: (update) => resolvePromise(update),
        reject: (error) => rejectPromise(error),
        timer,
      });
    });
  };

  const stop = async (): Promise<void> => {
    if (exited) return;
    child.stdin.end();
    child.kill('SIGTERM');
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
    await exitPromise;
    clearTimeout(killTimer);
  };

  return { child, frames, updates, request, waitForUpdate, stop };
};
