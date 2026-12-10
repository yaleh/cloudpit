import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Test-side helper for the fake `codebuddy` executable.
 *
 * Two isolations matter here and they are different from the agy helper's:
 *
 *   1. Every child gets a throwaway HOME, so no test can read `~/.codebuddy`.
 *      With no credential file in that HOME the fake runs its LOGGED-OUT arm —
 *      `initialize` succeeds, every session method answers -32000 auth — which
 *      is the measured real behaviour. A test that wants the logged-in arm asks
 *      for it explicitly (`authenticated: true`).
 *   2. PATH contains exactly one directory: a private `bin/` holding a `node`
 *      symlink, so the fake's `#!/usr/bin/env node` shebang resolves without
 *      exposing the machine's real `codebuddy` (on this host it lives in the
 *      same nvm bin directory as node). The fake itself is spawned by absolute
 *      path, and `command -v codebuddy` is empty under that PATH.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The measured CLI version every fixture was captured against. */
export const MEASURED_CODEBUDDY_VERSION = '2.190.0';

export const FAKE_CODEBUDDY_SOURCE = path.join(HERE, '..', 'fixtures', 'fake-codebuddy.mjs');

const CREDENTIAL_RELATIVE = path.join(
  '.local',
  'share',
  'CodeBuddyExtension',
  'Data',
  'Public',
  'auth',
  'Tencent-Cloud.coding-copilot.info',
);

export interface FakeCodebuddySandbox {
  /** Throwaway root; `bin/node` and `fake/codebuddy` live here. */
  readonly dir: string;
  /** The fake executable, spawned by absolute path (never by name). */
  readonly executable: string;
  /** Throwaway HOME passed to every child. */
  readonly homeDir: string;
  /** The credential file path the fake reads to decide it is logged in. */
  readonly credentialPath: string;
  /** Environment for spawning the fake: HOME/PATH are the sandbox's own. */
  readonly env: NodeJS.ProcessEnv;
  dispose(): Promise<void>;
}

export interface FakeCodebuddyRun {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CreateFakeCodebuddySandboxOptions {
  /** Overrides what `codebuddy --version` prints (negative arm of the version guard). */
  version?: string;
  /** Writes a measured-shape credential file, enabling the logged-in arm. */
  authenticated?: boolean;
  /** Extra environment for children; HOME/PATH still point at the sandbox. */
  env?: NodeJS.ProcessEnv;
}

export const createFakeCodebuddySandbox = async (
  options: CreateFakeCodebuddySandboxOptions = {},
): Promise<FakeCodebuddySandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-codebuddy-'));
  const binDir = path.join(dir, 'bin');
  const fakeDir = path.join(dir, 'fake');
  const homeDir = path.join(dir, 'home');
  await mkdir(binDir, { recursive: true });
  await mkdir(fakeDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });

  // Only `node` is on PATH. Deliberately NOT the real nvm bin directory: on
  // this host that directory holds the real codebuddy binary.
  await symlink(process.execPath, path.join(binDir, 'node'));

  const executable = path.join(fakeDir, 'codebuddy');
  await copyFile(FAKE_CODEBUDDY_SOURCE, executable);
  await chmod(executable, 0o755);

  const credentialPath = path.join(homeDir, CREDENTIAL_RELATIVE);
  if (options.authenticated) {
    await mkdir(path.dirname(credentialPath), { recursive: true });
    await writeFile(credentialPath, JSON.stringify({
      account: {
        uid: 'fixture-uid',
        nickname: 'fixture-operator',
        uin: 'fixture-uin',
        type: 'fixture',
        lastLogin: '2099-01-01T00:00:00.000Z',
      },
      auth: {
        accessToken: 'fixture-access-token',
        refreshToken: 'fixture-refresh-token',
        tokenType: 'Bearer',
        sessionState: 'active',
        domain: 'fixture.example',
        expiresAt: '2099-01-01T00:00:00.000Z',
        refreshExpiresAt: '2099-02-01T00:00:00.000Z',
        lastRefreshTime: '2099-01-01T00:00:00.000Z',
      },
      accounts: [],
    }));
  }

  const env: NodeJS.ProcessEnv = {
    ...options.env,
    HOME: homeDir,
    PATH: binDir,
  };
  if (options.version !== undefined) {
    env.FAKE_CODEBUDDY_VERSION = options.version;
  }

  return {
    dir,
    executable,
    homeDir,
    credentialPath,
    env,
    dispose: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
};

/** Runs the fake synchronously (version reads and headless one-shots). */
export const runFakeCodebuddy = (
  sandbox: FakeCodebuddySandbox,
  args: readonly string[],
  options: { input?: string; timeoutMs?: number } = {},
): FakeCodebuddyRun => {
  const result = spawnSync(sandbox.executable, [...args], {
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

/** Spawns the fake without waiting; the caller owns the child process. */
export const spawnFakeCodebuddy = (
  sandbox: FakeCodebuddySandbox,
  args: readonly string[],
): ChildProcessWithoutNullStreams =>
  spawn(sandbox.executable, [...args], { cwd: sandbox.dir, env: sandbox.env, stdio: ['pipe', 'pipe', 'pipe'] });

/**
 * The version guard: throws a readable error instead of silently accepting a
 * different CLI. The M0 contract is pinned to what was measured; a different
 * version has to be re-measured, not assumed compatible.
 */
export const assertMeasuredCodebuddyVersion = (version: string): void => {
  if (version.trim() === MEASURED_CODEBUDDY_VERSION) return;
  const shown = version.trim() === '' ? '<empty>' : JSON.stringify(version.trim());
  throw new Error(
    `unexpected codebuddy version ${shown}: the contract was measured against `
    + `${MEASURED_CODEBUDDY_VERSION}; re-measure the protocol before widening the version guard`,
  );
};

export interface AcpFrame {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
  [key: string]: unknown;
}

export interface FakeAcpTransport {
  readonly child: ChildProcessWithoutNullStreams;
  /** Every frame (responses, notifications and client requests), in arrival order. */
  readonly frames: AcpFrame[];
  /** Every `session/update` notification, unwrapped to its `update` object. */
  readonly updates: AcpFrame[];
  request(method: string, params?: unknown, timeoutMs?: number): Promise<AcpFrame>;
  /** Sends a JSON-RPC notification (no id) — the measured cancel form. */
  notify(method: string, params?: unknown): void;
  waitForUpdate(predicate: (update: AcpFrame) => boolean, timeoutMs?: number): Promise<AcpFrame>;
  waitForFrame(predicate: (frame: AcpFrame) => boolean, timeoutMs?: number): Promise<AcpFrame>;
  stop(): Promise<void>;
}

/** What the fake's client-request arms get answered with. */
const CLIENT_ANSWERS: Record<string, unknown> = {
  'terminal/create': { terminalId: 't1' },
  'terminal/wait_for_exit': { exitCode: 0 },
  'terminal/output': {
    output: 'Stdout: TERMINAL-OK\r\n\nStderr: (empty)\nExit Code: 0\nSignal: (none)\nWall Time: 0.0s',
  },
  'terminal/release': {},
  'fs/write_text_file': null,
  'fs/read_text_file': { content: 'FS-READ-OK' },
};

/**
 * Spawns the fake `codebuddy --acp` and speaks the measured newline-delimited
 * JSON-RPC 2.0 protocol. `session/request_permission` is answered with the
 * configured decision and terminal/fs client requests are answered with
 * stand-ins, because those are the client's half of the measured contract.
 */
export const spawnFakeCodebuddyAcp = (
  sandbox: FakeCodebuddySandbox,
  options: { permissionDecision?: 'allow' | 'allow_always' | 'reject' } = {},
): FakeAcpTransport => {
  const child = spawnFakeCodebuddy(sandbox, ['--acp']);

  const frames: AcpFrame[] = [];
  const updates: AcpFrame[] = [];
  const pending = new Map<number | string, (frame: AcpFrame) => void>();
  const frameWaiters: Array<{
    token: object;
    predicate: (frame: AcpFrame) => boolean;
    resolve: (frame: AcpFrame) => void;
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

  const settleFrameWaiters = (frame: AcpFrame): void => {
    for (const waiter of [...frameWaiters]) {
      if (!waiter.predicate(frame)) continue;
      frameWaiters.splice(frameWaiters.indexOf(waiter), 1);
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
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
      settleFrameWaiters(frame);

      if (frame.method === 'session/update') {
        const params = frame.params as { update?: AcpFrame } | undefined;
        if (params?.update) updates.push(params.update);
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

      if (typeof frame.method === 'string' && Object.prototype.hasOwnProperty.call(CLIENT_ANSWERS, frame.method)) {
        writeFrame({ jsonrpc: '2.0', id: frame.id ?? null, result: CLIENT_ANSWERS[frame.method] });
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
    for (const resolve of [...pending.values()]) {
      resolve({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'fake codebuddy exited' } });
    }
    pending.clear();
    for (const waiter of [...frameWaiters]) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('fake codebuddy exited before the awaited frame'));
    }
    frameWaiters.length = 0;
  });

  const request = (method: string, params?: unknown, timeoutMs = 20_000): Promise<AcpFrame> => {
    const id = nextRequestId++;
    writeFrame({ jsonrpc: '2.0', id, method, params });
    return new Promise<AcpFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`fake codebuddy did not answer ${method} within ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, (frame) => {
        clearTimeout(timer);
        resolve(frame);
      });
    });
  };

  const waitForFrame = (
    predicate: (frame: AcpFrame) => boolean,
    timeoutMs = 20_000,
  ): Promise<AcpFrame> => {
    const existing = frames.find((frame) => predicate(frame));
    if (existing) return Promise.resolve(existing);
    return new Promise<AcpFrame>((resolvePromise, rejectPromise) => {
      const token = {};
      const timer = setTimeout(() => {
        const index = frameWaiters.findIndex((waiter) => waiter.token === token);
        if (index >= 0) frameWaiters.splice(index, 1);
        rejectPromise(new Error(`fake codebuddy sent no matching frame within ${timeoutMs}ms`));
      }, timeoutMs);
      frameWaiters.push({
        token,
        predicate,
        resolve: (frame) => resolvePromise(frame),
        reject: (error) => rejectPromise(error),
        timer,
      });
    });
  };

  const waitForUpdate = (
    predicate: (update: AcpFrame) => boolean,
    timeoutMs = 20_000,
  ): Promise<AcpFrame> => {
    const existing = updates.find((update) => predicate(update));
    if (existing) return Promise.resolve(existing);
    return waitForFrame((frame) => {
      if (frame.method !== 'session/update') return false;
      const params = frame.params as { update?: AcpFrame } | undefined;
      return Boolean(params?.update && predicate(params.update));
    }, timeoutMs).then(() => {
      const found = updates.find((update) => predicate(update));
      if (!found) throw new Error('frame arrived without its unwrapped update');
      return found;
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

  return { child, frames, updates, request, notify: (method, params) => writeFrame({ jsonrpc: '2.0', method, params }), waitForUpdate, waitForFrame, stop };
};
