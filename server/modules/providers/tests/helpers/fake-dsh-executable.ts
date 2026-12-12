import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Test-side helper for the fake `dsh` executable.
 *
 * Every child gets a throwaway HOME and a private PATH. `bin/` holds a `node`
 * symlink (so the fake's `#!/usr/bin/env node` shebang resolves) and nothing
 * else, so a host with the real `dsh` installed cannot be reached by name. The
 * fake itself is spawned from the sandbox's absolute path.
 *
 * The M0 contract is fixtures-and-fake only: no production provider module is
 * imported here, and the contract test must pass on a clean checkout with no
 * DSH installation and no DeepSeek credential.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The measured CLI version every fixture was captured against. */
export const MEASURED_DSH_VERSION = '0.2.2-rc.5';

/** The only profile the M0 contract covers. */
export const DSH_ACP_PROFILE = 'acp';

export const FAKE_DSH_SOURCE = path.join(HERE, '..', 'fixtures', 'fake-dsh.mjs');

export interface FakeDshSandbox {
  /** Throwaway root; `bin/dsh`, `home/` and `dsh-home/` live here. */
  readonly dir: string;
  /** The fake executable, spawned by absolute path. */
  readonly executable: string;
  /** Throwaway OS home; `~/.dsh` must never appear under it. */
  readonly homeDir: string;
  /** Explicit per-user DSH_HOME root. */
  readonly dshHome: string;
  /** Environment for spawning the fake: HOME/DSH_HOME/PATH are the sandbox's own. */
  readonly env: NodeJS.ProcessEnv;
  dispose(): Promise<void>;
}

export interface FakeDshRun {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CreateFakeDshSandboxOptions {
  /** Overrides what `dsh --version` prints (negative arm of the version guard). */
  version?: string;
  /** Extra environment for children; HOME/DSH_HOME/PATH still point at the sandbox. */
  env?: NodeJS.ProcessEnv;
}

export const createFakeDshSandbox = async (
  options: CreateFakeDshSandboxOptions = {},
): Promise<FakeDshSandbox> => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-dsh-'));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  const dshHome = path.join(dir, 'dsh-home');
  await mkdir(binDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  await mkdir(dshHome, { recursive: true });

  await symlink(process.execPath, path.join(binDir, 'node'));
  const executable = path.join(binDir, 'dsh');
  await copyFile(FAKE_DSH_SOURCE, executable);
  await chmod(executable, 0o755);

  const env: NodeJS.ProcessEnv = {
    ...options.env,
    HOME: homeDir,
    DSH_HOME: dshHome,
    PATH: binDir,
  };
  if (options.version !== undefined) {
    env.FAKE_DSH_VERSION = options.version;
  }

  return {
    dir,
    executable,
    homeDir,
    dshHome,
    env,
    dispose: async () => {
      await rm(dir, { recursive: true, force: true });
    },
  };
};

/** Writes a compression overlay patch into the sandbox and returns its path. */
export const writeCompressionPatch = async (
  sandbox: FakeDshSandbox,
  compression: 'none' | 'zstd',
  options: { restateRoot?: boolean } = {},
): Promise<string> => {
  const file = path.join(sandbox.dir, `compression-${compression}.patch.yml`);
  const rows = ['- id: session-persistence-jsonl', '  config:'];
  if (options.restateRoot !== false) rows.push("    root: !!js dshHomePath('sessions')");
  rows.push(`    compression: ${compression}`);
  await writeFile(file, `${rows.join('\n')}\n`);
  return file;
};

/** Runs the fake synchronously (version reads, dumps, fail-closed arms). */
export const runFakeDsh = (
  sandbox: FakeDshSandbox,
  args: readonly string[],
  options: { input?: string; timeoutMs?: number; cwd?: string } = {},
): FakeDshRun => {
  const result = spawnSync(sandbox.executable, [...args], {
    cwd: options.cwd ?? sandbox.dir,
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
export const spawnFakeDsh = (
  sandbox: FakeDshSandbox,
  args: readonly string[],
  options: { cwd?: string } = {},
): ChildProcessWithoutNullStreams =>
  spawn(sandbox.executable, [...args], {
    cwd: options.cwd ?? sandbox.dir,
    env: sandbox.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

/**
 * The version guard: the M0 contract is pinned to what was measured. A
 * different version has to be re-measured, not assumed compatible.
 */
export const assertMeasuredDshVersion = (version: string): void => {
  if (version.trim() === MEASURED_DSH_VERSION) return;
  const shown = version.trim() === '' ? '<empty>' : JSON.stringify(version.trim());
  throw new Error(
    `unexpected dsh version ${shown}: the contract was measured against `
    + `${MEASURED_DSH_VERSION}; re-measure the protocol before widening the version guard`,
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

export interface FakeDshAcpTransport {
  readonly child: ChildProcessWithoutNullStreams;
  /** Every inbound frame (responses, notifications and client requests), in arrival order. */
  readonly frames: AcpFrame[];
  /** Every outbound client frame, so a test can assert the id-less cancel form. */
  readonly sent: AcpFrame[];
  /** Every `session/update` notification, unwrapped to its `update` object. */
  readonly updates: AcpFrame[];
  request(method: string, params?: unknown, timeoutMs?: number): Promise<AcpFrame>;
  /** Sends a JSON-RPC notification (no id) — the measured cancel form. */
  notify(method: string, params?: unknown): void;
  waitForUpdate(predicate: (update: AcpFrame) => boolean, timeoutMs?: number): Promise<AcpFrame>;
  waitForFrame(predicate: (frame: AcpFrame) => boolean, timeoutMs?: number): Promise<AcpFrame>;
  stop(): Promise<void>;
}

export interface SpawnFakeDshAcpOptions {
  /** How the test client answers `session/request_permission`. */
  permissionDecision?: 'allow-once' | 'reject-once';
  /** Compression overlay patches applied to the fake's launch argv. */
  patchFiles?: readonly string[];
  /** Workspace cwd for the child process. */
  cwd?: string;
}

/**
 * Spawns the fake `dsh --profile acp` and speaks the measured newline-delimited
 * JSON-RPC 2.0 protocol. `session/request_permission` is answered with the
 * configured decision, because that reply is the client's half of the measured
 * contract. Terminal/filesystem client requests are not advertised by the
 * measured dsh capabilities and are answered with a method-not-found error.
 */
export const spawnFakeDshAcp = (
  sandbox: FakeDshSandbox,
  options: SpawnFakeDshAcpOptions = {},
): FakeDshAcpTransport => {
  const args = ['--profile', DSH_ACP_PROFILE];
  for (const file of options.patchFiles ?? []) args.push('--patch', file);
  const child = spawnFakeDsh(sandbox, args, { cwd: options.cwd });

  const frames: AcpFrame[] = [];
  const sent: AcpFrame[] = [];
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
  const exitPromise = new Promise<void>((resolvePromise) => {
    exitResolve = resolvePromise;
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
    sent.push(frame);
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (line === '') continue;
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
        if (params?.update !== undefined) updates.push(params.update);
        continue;
      }

      if (frame.method === 'session/request_permission') {
        writeFrame({
          jsonrpc: '2.0',
          id: frame.id ?? null,
          result: {
            outcome: {
              outcome: 'selected',
              optionId: options.permissionDecision ?? 'allow-once',
            },
          },
        });
        continue;
      }

      if (typeof frame.method === 'string' && frame.id !== undefined && frame.id !== null) {
        writeFrame({
          jsonrpc: '2.0',
          id: frame.id,
          error: { code: -32601, message: `Method not found: ${frame.method}` },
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
    for (const resolve of [...pending.values()]) {
      resolve({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'fake dsh exited' } });
    }
    pending.clear();
    for (const waiter of [...frameWaiters]) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('fake dsh exited before the awaited frame'));
    }
    frameWaiters.length = 0;
  });

  const request = (method: string, params?: unknown, timeoutMs = 20_000): Promise<AcpFrame> => {
    const id = nextRequestId;
    nextRequestId += 1;
    writeFrame({ jsonrpc: '2.0', id, method, params });
    return new Promise<AcpFrame>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`fake dsh did not answer ${method} within ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, (frame) => {
        clearTimeout(timer);
        resolvePromise(frame);
      });
    });
  };

  const waitForFrame = (
    predicate: (frame: AcpFrame) => boolean,
    timeoutMs = 20_000,
  ): Promise<AcpFrame> => {
    const existing = frames.find((frame) => predicate(frame));
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise<AcpFrame>((resolvePromise, rejectPromise) => {
      const token = {};
      const timer = setTimeout(() => {
        const index = frameWaiters.findIndex((waiter) => waiter.token === token);
        if (index >= 0) frameWaiters.splice(index, 1);
        rejectPromise(new Error(`fake dsh sent no matching frame within ${timeoutMs}ms`));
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
    if (existing !== undefined) return Promise.resolve(existing);
    return waitForFrame((frame) => {
      if (frame.method !== 'session/update') return false;
      const params = frame.params as { update?: AcpFrame } | undefined;
      return params?.update !== undefined && predicate(params.update);
    }, timeoutMs).then(() => {
      const found = updates.find((update) => predicate(update));
      if (found === undefined) throw new Error('frame arrived without its unwrapped update');
      return found;
    });
  };

  const stop = async (): Promise<void> => {
    if (exited) return;
    child.stdin.end();
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 2_000);
    await exitPromise;
    clearTimeout(killTimer);
  };

  return {
    child,
    frames,
    sent,
    updates,
    request,
    notify: (method, params) => writeFrame({ jsonrpc: '2.0', method, params }),
    waitForUpdate,
    waitForFrame,
    stop,
  };
};

/** One parsed `- id:` entry from a `--dump-config` layer. */
export interface ParsedDumpRow {
  readonly id: string;
  readonly name?: string;
  readonly disabled?: boolean;
  readonly inject: readonly string[];
  readonly config: Readonly<Record<string, string>>;
}

/** One `# == <label>` block from a `--dump-config` tree. */
export interface ParsedDumpLayer {
  readonly label: string;
  readonly rows: readonly ParsedDumpRow[];
}

const unquote = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1);
  return trimmed;
};

/**
 * Parses the composed profile tree emitted by `dsh --profile acp --dump-config`.
 * The M0 contract only needs the layer labels, row ids/names, `inject` entries
 * and flat `config` scalars, so this deliberately does not implement general
 * YAML (the measured dump's `!!js` values are kept verbatim).
 */
export const parseDshConfigDump = (text: string): ParsedDumpLayer[] => {
  const layers: ParsedDumpLayer[] = [];
  let label = '';
  let rows: ParsedDumpRow[] = [];
  let row: { id: string; name?: string; disabled?: boolean; inject: string[]; config: Record<string, string> } | undefined;
  let section: 'none' | 'config' | 'inject' = 'none';

  const flushRow = (): void => {
    if (row !== undefined) rows.push(row);
    row = undefined;
    section = 'none';
  };
  const flushLayer = (): void => {
    flushRow();
    if (label !== '') layers.push({ label, rows: [...rows] });
    rows = [];
  };

  for (const line of text.split('\n')) {
    if (line.startsWith('# == ')) {
      flushLayer();
      label = line.slice('# == '.length).trim();
      continue;
    }
    if (line.startsWith('- id: ')) {
      flushRow();
      row = { id: line.slice('- id: '.length).trim(), inject: [], config: {} };
      continue;
    }
    if (row === undefined) continue;
    if (line.startsWith('  name: ')) {
      row.name = unquote(line.slice('  name: '.length));
      continue;
    }
    if (line.startsWith('  disabled: ')) {
      row.disabled = line.slice('  disabled: '.length).trim() === 'true';
      continue;
    }
    if (line.trimEnd() === '  config:') {
      section = 'config';
      continue;
    }
    if (line.trimEnd() === '  inject:') {
      section = 'inject';
      continue;
    }
    if (section === 'inject' && line.trimStart().startsWith('- ')) {
      row.inject.push(line.trimStart().slice(2).trim());
      continue;
    }
    if (section === 'config' && line.startsWith('    ')) {
      const colon = line.indexOf(':');
      if (colon > 0) {
        row.config[line.slice(4, colon).trim()] = line.slice(colon + 1).trim();
      }
    }
  }
  flushLayer();
  return layers;
};
