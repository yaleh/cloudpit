import { randomUUID } from 'node:crypto';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { stringify as stringifyYaml } from 'yaml';

import {
  createProcessGroupControl,
  stopProcessGroup,
  type ProcessGroupStopResult,
} from '@/modules/providers/shared/base/process-group-control.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError, isRecord, readOptionalString } from '@/shared/utils.js';

import {
  DSH_CLIENT_CAPABILITIES,
  type DshAcpPermissionRequest,
} from './permission-bridge.js';

export type { DshAcpPermissionRequest } from './permission-bridge.js';

/**
 * The resident `dsh --profile acp` wire (M2).
 *
 * Measured contract (`docs/proposals/dsh-provider-integration.md`):
 *
 *   · transport is newline-delimited JSON-RPC 2.0 over stdio;
 *   · the pinned package is `@deepseek-ai/dsh@0.2.2-rc.5` and the only profile
 *     this build covers is `acp`;
 *   · `compression:none` is a launch-time overlay patch that must restate
 *     `session-persistence-jsonl.config.root` (the overlay replaces the whole
 *     `config` object), so {@link DSH_COMPRESSION_PATCH_TEXT} carries both;
 *   · `session/cancel` is a notification with no id and no response frame;
 *   · an unsupported method (`session/load`) must be refused by this client
 *     before a frame is written, not forwarded to the server.
 *
 * This file owns exactly that envelope: the process group, the launch facts,
 * request/notification/response correlation and the server's own
 * `session/request_permission` request. Conversations, turns and cwds belong to
 * `driver.ts`; this layer never decides which session a frame is about.
 */

export const DSH_PINNED_PACKAGE_NAME = '@deepseek-ai/dsh';
export const DSH_PINNED_PACKAGE_VERSION = '0.2.2-rc.5';
/** The exact launch specifier: a floating version would silently re-measure the contract. */
export const DSH_PACKAGE_SPECIFIER = `${DSH_PINNED_PACKAGE_NAME}@${DSH_PINNED_PACKAGE_VERSION}`;

/** The only profile the M0 contract covers. */
export const DSH_ACP_PROFILE = 'acp';

/** The launch patch's filename under `<DSH_HOME>/profiles/acp/`. */
export const DSH_COMPRESSION_PATCH_RELATIVE_PATH = [
  'profiles',
  'acp',
  'cloudpit-compression-none.patch.yml',
] as const;

/**
 * The measured overlay shape. `root` must be restated: the patch replaces the
 * row's whole `config` object, and a patch that omits it fails startup with
 * `$.root missing required value`.
 */
export const DSH_COMPRESSION_PATCH_TEXT = [
  '- id: session-persistence-jsonl',
  '  config:',
  "    root: !!js dshHomePath('sessions')",
  '    compression: none',
  '',
].join('\n');

function processStartTicks(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
    return fields[19] ?? null;
  } catch {
    return null;
  }
}

function processGroupExists(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (failure) {
    return (failure as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function reconcileHostCredentialDirectories(dshHome: string): void {
  const hostsRoot = path.join(dshHome, '.cloudpit', 'hosts');
  let entries: string[];
  try {
    entries = readdirSync(hostsRoot);
  } catch (failure) {
    if ((failure as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw failure;
  }
  for (const entry of entries) {
    const directory = path.join(hostsRoot, entry);
    let owner: { pid?: unknown; startTicks?: unknown };
    try {
      owner = JSON.parse(readFileSync(path.join(directory, 'owner.json'), 'utf8')) as typeof owner;
    } catch {
      console.warn('[DshAcpHost] preserving a credential directory without a readable process identity');
      continue;
    }
    if (typeof owner.pid !== 'number' || !Number.isSafeInteger(owner.pid) || typeof owner.startTicks !== 'string') {
      console.warn('[DshAcpHost] preserving a credential directory with an invalid process identity');
      continue;
    }
    const currentTicks = processStartTicks(owner.pid);
    if (currentTicks === owner.startTicks || processGroupExists(owner.pid)) continue;
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * The ACP request methods this build may send.
 *
 * `session/load` is deliberately absent: the measured ACP route did not
 * register it (proposal §3), so naming it here would advertise a resume shape
 * the server never answered. Typed verbs go through {@link DshAcpHost.request},
 * which refuses anything outside this list BEFORE writing.
 */
export const DSH_VERIFIED_ACP_METHODS = [
  'initialize',
  'session/new',
  'session/list',
  'session/resume',
  'session/close',
  'session/set_config_option',
  'session/prompt',
] as const;

export type DshVerifiedAcpMethod = (typeof DSH_VERIFIED_ACP_METHODS)[number];

/** The only notification this client may send. */
export const DSH_ACP_NOTIFICATIONS = ['session/cancel'] as const;

export type DshAcpNotification = (typeof DSH_ACP_NOTIFICATIONS)[number];

/** Error codes this wire layer states, so callers can branch without parsing prose. */
export const DSH_ACP_METHOD_UNSUPPORTED_CODE = 'DSH_ACP_METHOD_UNSUPPORTED';
export const DSH_ACP_RPC_ERROR_CODE = 'DSH_ACP_RPC_ERROR';
export const DSH_ACP_TIMEOUT_CODE = 'DSH_ACP_REQUEST_TIMEOUT';
export const DSH_ACP_EXITED_CODE = 'DSH_ACP_EXITED';
export const DSH_ACP_CLOSED_CODE = 'DSH_ACP_CLOSED';
export const DSH_ACP_HOME_MISSING_CODE = 'DSH_ACP_HOME_MISSING';
export const DSH_ACP_INVALID_FRAME_CODE = 'DSH_ACP_INVALID_FRAME';

export type DshPermissionDecision = 'allow-once' | 'reject-once';

export type DshAcpProfileSnapshot = {
  endpoint: { kind: 'official' | 'litellm'; baseURL: string; model: string };
  apiKey: string;
  dshHome: string;
};

export type DshAcpLaunchOptions = {
  /** The explicit per-user DSH_HOME this process must use. */
  dshHome: string;
  /**
   * Executable override. Production leaves this unset and launches the pinned
   * package through `npx`; the fake executable arm supplies an absolute path.
   */
  command?: string;
  /** Arguments prepended before the launcher flags when `command` is set. */
  commandArgs?: readonly string[];
  /** Extra environment; `DSH_HOME` always wins over an inherited value. */
  env?: NodeJS.ProcessEnv;
  /** Overrides the deterministic patch path (tests pin it explicitly). */
  patchPath?: string;
  /** Launch-time endpoint and key snapshot supplied by the Cloudpit settings source. */
  profile?: DshAcpProfileSnapshot;
};

export type DshAcpLaunchFacts = {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  home: string;
  packageSpecifier: typeof DSH_PACKAGE_SPECIFIER;
  profile: typeof DSH_ACP_PROFILE;
  patchPath: string;
  patchText: string;
  hostCredentialDirectory: string | null;
  compression: 'none';
};

/**
 * Writes the compression overlay and builds the launch facts.
 *
 * The exact pin is always present as {@link DshAcpLaunchFacts.packageSpecifier};
 * when the launcher is `npx` it is also an argv token (`npx -y
 * @deepseek-ai/dsh@0.2.2-rc.5 --profile acp --patch …`). A direct executable
 * override (the test fake, or a locally installed binary) takes the profile and
 * patch flags directly, because a binary does not consume a package specifier.
 */
export const prepareDshAcpLaunch = async (
  options: DshAcpLaunchOptions,
): Promise<DshAcpLaunchFacts> => {
  const home = options.dshHome.trim();
  if (!home) {
    throw new AppError('DSH ACP launch requires an explicit per-user DSH_HOME.', {
      code: DSH_ACP_HOME_MISSING_CODE,
      statusCode: 500,
    });
  }

  const patchPath = options.patchPath
    ?? path.join(home, ...DSH_COMPRESSION_PATCH_RELATIVE_PATH);
  await mkdir(path.dirname(patchPath), { recursive: true });

  let hostCredentialDirectory: string | null = null;
  let patchText = DSH_COMPRESSION_PATCH_TEXT;
  if (options.profile !== undefined) {
    await mkdir(home, { recursive: true, mode: 0o700 });
    await chmod(home, 0o700);
    reconcileHostCredentialDirectories(home);
    if (options.profile.apiKey.trim() === '') {
      throw new AppError('DSH ACP launch requires a configured API key.', {
        code: 'DSH_CREDENTIAL_MISSING', statusCode: 409,
      });
    }
    hostCredentialDirectory = path.join(home, '.cloudpit', 'hosts', randomUUID());
    await mkdir(hostCredentialDirectory, { recursive: true, mode: 0o700 });
    await chmod(path.dirname(hostCredentialDirectory), 0o700);
    await chmod(hostCredentialDirectory, 0o700);
    const credentialsPath = path.join(hostCredentialDirectory, 'credentials.yaml');
    try {
      await writeFile(credentialsPath, stringifyYaml({ version: 1, refs: { DEEPSEEK_API_KEY: options.profile.apiKey } }), {
        encoding: 'utf8', mode: 0o600, flag: 'wx',
      });
      const settingsPatch = stringifyYaml([
        { id: 'credentials', config: { path: credentialsPath } },
        {
          id: 'llm-deepseek',
          config: {
            baseURL: options.profile.endpoint.baseURL,
            apiKeyEnv: 'DEEPSEEK_API_KEY',
            models: [{ id: options.profile.endpoint.model, name: options.profile.endpoint.model }],
          },
        },
        { id: 'acp', config: { provider: 'deepseek-official', model: options.profile.endpoint.model } },
      ]);
      patchText += settingsPatch;
      await writeFile(patchPath, patchText, 'utf8');
    } catch (error) {
      await rm(hostCredentialDirectory, { recursive: true, force: true });
      throw error;
    }
  } else {
    await writeFile(patchPath, patchText, 'utf8');
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...options.env,
    DSH_HOME: home,
  };
  if (options.profile !== undefined) {
    delete env.DEEPSEEK_API_KEY;
    delete env.DEEPSEEK_BASE_URL;
  }

  const launcherFlags = ['--profile', DSH_ACP_PROFILE, '--patch', patchPath];
  const command = options.command ?? 'npx';
  const args = options.command
    ? [...(options.commandArgs ?? []), ...launcherFlags]
    : ['-y', DSH_PACKAGE_SPECIFIER, ...launcherFlags];

  return {
    command,
    args,
    env,
    home,
    packageSpecifier: DSH_PACKAGE_SPECIFIER,
    profile: DSH_ACP_PROFILE,
    patchPath,
    patchText,
    hostCredentialDirectory,
    compression: 'none',
  };
};

/** Refuses a method outside the measured set before any frame is written. */
export const assertDshVerifiedAcpMethod = (method: string): DshVerifiedAcpMethod => {
  if ((DSH_VERIFIED_ACP_METHODS as readonly string[]).includes(method)) {
    return method as DshVerifiedAcpMethod;
  }
  throw new AppError(
    `DSH ACP method "${method}" is not part of the measured contract; refusing to forward it.`,
    {
      code: DSH_ACP_METHOD_UNSUPPORTED_CODE,
      statusCode: 400,
      details: { method, supported: [...DSH_VERIFIED_ACP_METHODS] },
    },
  );
};

/**
 * Caller hooks for one request.
 *
 * `session/prompt` replies only when the whole turn ends, so its window can
 * fire while the agent is still working. Dropping the correlation id at that
 * moment is what made the eventual answer invisible: the reply arrived as
 * "reply for unknown id" and the transcript never learned the turn had
 * completed. `onLateReply` keeps the id addressable until that terminal frame
 * lands, and hands its settlement (result or error) to the caller instead.
 */
export type DshAcpRequestHooks = {
  /** Called with the settlement of a reply that arrived after the timeout already rejected the caller. */
  onLateReply?: (settlement: { result?: unknown; error?: Error }) => void;
};

type PendingRequest = {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  hooks: DshAcpRequestHooks | null;
  /** True once the window fired and the caller kept this id for its late reply. */
  lateSettled: boolean;
};

/** The JSON-RPC failure one reply frame describes, as the caller sees it. */
const rpcErrorFor = (method: string, error: DshAcpInboundFrame['error']): AppError => {
  const details: DshAcpRpcErrorDetails = {
    method,
    code: typeof error?.code === 'number' ? error.code : null,
    message: readOptionalString(error?.message) ?? 'unknown error',
    data: error?.data ?? null,
  };
  return new AppError(
    `DSH ACP ${method} failed: ${details.message}`,
    { code: DSH_ACP_RPC_ERROR_CODE, statusCode: 502, details },
  );
};

export type DshPermissionResponder = (result: AnyRecord) => void;

export type DshAcpHostOptions = {
  launch: DshAcpLaunchFacts;
  /** Per-request ceiling; defaults to two minutes. */
  requestTimeoutMs?: number;
  /** The decision a host with no permission handler answers a permission request with. */
  permissionDecision?: DshPermissionDecision;
  /**
   * Installs the approval bridge for `session/request_permission`.
   *
   * When present it answers the request instead of `permissionDecision`, which
   * becomes the fallback a bridgeless host (a bare transport test) keeps. The
   * handler is given the JSON-RPC id and a responder that writes the result
   * frame, so the bridge owns the decision and this layer owns the wire.
   */
  permissionHandler?: (
    requestId: number | string,
    request: DshAcpPermissionRequest,
    respond: DshPermissionResponder,
  ) => void;
  onUpdate?: (params: { sessionId?: string; update?: AnyRecord }) => void;
  onExit?: (reason: string) => void;
  onProtocolError?: (message: string) => void;
  /** SIGTERM grace before SIGKILL on shutdown. */
  graceMs?: number;
  /** Post-SIGKILL wait. */
  killMs?: number;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

export type DshAcpInboundFrame = {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

/** The error body a JSON-RPC failure carries on `AppError.details`. */
export type DshAcpRpcErrorDetails = {
  method: string;
  code: number | null;
  message: string;
  data: unknown;
};

/** True when a `session/resume` failure is the measured cwd-mismatch refusal. */
export const isDshAcpCwdMismatch = (error: unknown): boolean => {
  if (!(error instanceof AppError) || error.code !== DSH_ACP_RPC_ERROR_CODE) return false;
  const details = isRecord(error.details) ? error.details : null;
  const message = readOptionalString(details?.message) ?? error.message;
  const code = typeof details?.code === 'number' ? details.code : null;
  return code === -32602 && /cwd does not match/i.test(message);
};

/**
 * One long-lived ACP process: its group, framing and correlation.
 *
 * Spawning is explicit (`start()`), so a caller can build the object, assert
 * the launch facts, and only then let the process exist. Shutdown closes stdin
 * first (the protocol's own "no more requests" signal) and then signals the
 * whole group, because `dsh` may start worker processes.
 */
export class DshAcpHost {
  private readonly launch: DshAcpLaunchFacts;
  private readonly requestTimeoutMs: number;
  private readonly permissionDecision: DshPermissionDecision;
  private readonly permissionHandler?: DshAcpHostOptions['permissionHandler'];
  private readonly onUpdate?: DshAcpHostOptions['onUpdate'];
  private readonly onExit?: DshAcpHostOptions['onExit'];
  private readonly onProtocolError: (message: string) => void;
  private readonly graceMs?: number;
  private readonly killMs?: number;

  private child: ChildProcessWithoutNullStreams | null = null;
  private control: ReturnType<typeof createProcessGroupControl> | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private closed = false;
  private exitReason: string | null = null;
  private terminating = false;
  private stopped: Promise<ProcessGroupStopResult> | null = null;
  private initializeResult: unknown = null;

  constructor(options: DshAcpHostOptions) {
    this.launch = options.launch;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.permissionDecision = options.permissionDecision ?? 'reject-once';
    this.permissionHandler = options.permissionHandler;
    this.onUpdate = options.onUpdate;
    this.onExit = options.onExit;
    this.onProtocolError = options.onProtocolError ?? (() => {});
    this.graceMs = options.graceMs;
    this.killMs = options.killMs;
  }

  get pid(): number | null {
    return typeof this.child?.pid === 'number' ? this.child.pid : null;
  }

  get initialized(): unknown {
    return this.initializeResult;
  }

  isAlive(): boolean {
    return this.child !== null && this.exitReason === null && !this.closed
      && this.control !== null && this.control.isGroupAlive();
  }

  /** Starts the child as its own process-group leader. Idempotent. */
  start(): void {
    if (this.child) return;
    if (this.closed) {
      throw new AppError('DSH ACP host is closed.', { code: DSH_ACP_CLOSED_CODE, statusCode: 409 });
    }

    const child = spawn(this.launch.command, this.launch.args, {
      env: this.launch.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      // A group of its own: shutdown must reach any worker `dsh` started.
      detached: true,
    });
    this.child = child;
    this.control = createProcessGroupControl(child.pid, child);
    if (this.launch.hostCredentialDirectory !== null && typeof child.pid === 'number') {
      const startTicks = processStartTicks(child.pid);
      if (startTicks !== null) {
        try {
          writeFileSync(
            path.join(this.launch.hostCredentialDirectory, 'owner.json'),
            `${JSON.stringify({ pid: child.pid, startTicks })}\n`,
            { encoding: 'utf8', mode: 0o600, flag: 'wx' },
          );
        } catch {
          console.warn('[DshAcpHost] could not record the credential process identity; orphan cleanup will preserve it');
        }
      }
    }

    const reader = readline.createInterface({ input: child.stdout });
    reader.on('line', (line: string) => this.handleLine(line));
    // stderr is drained: an unread pipe can stall the child, and the ACP frames
    // are the contract while log lines are not client-visible.
    child.stderr.resume();
    // A missing/unspawnable executable emits `error` instead of `exit`.
    child.on('error', (error: Error) => {
      if (this.terminating) return;
      this.handleExit(`spawn error: ${error.message}`);
    });
    child.stdin.on('error', () => {
      // A write that loses the race with a dying process is dropped; the exit
      // path rejects the pending request rather than this stream event.
    });
    child.on('exit', (code, signal) => {
      if (this.terminating) return;
      this.handleExit(signal ? `signal ${signal}` : `exit ${code ?? 'unknown'}`);
    });
  }

  /**
   * Sends `initialize` and records its result.
   *
   * `clientCapabilities` is the measured empty object, frozen in
   * `permission-bridge.ts`: this client delegates neither terminal nor
   * filesystem access, and the agent never asked for either.
   */
  async initialize(
    params: Record<string, unknown> = {},
  ): Promise<unknown> {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { ...DSH_CLIENT_CAPABILITIES },
      ...params,
    });
    this.initializeResult = result;
    return result;
  }

  /**
   * Sends one measured request.
   *
   * Anything outside {@link DSH_VERIFIED_ACP_METHODS} is refused here, before
   * `writeFrame`, so an unsupported call can never reach the server.
   *
   * `hooks.onLateReply` opts the request into late-reply retention: when its
   * window fires the caller is rejected as before, but the id stays in the
   * pending map so the terminal frame is delivered to the hook rather than
   * reported as an unknown id.
   */
  request(
    method: string,
    params?: unknown,
    timeoutMs?: number,
    hooks?: DshAcpRequestHooks,
  ): Promise<unknown> {
    assertDshVerifiedAcpMethod(method);
    this.requireUsable();
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = {
        method,
        resolve,
        reject,
        timer: setTimeout(() => {
          pending.reject(new AppError(`DSH ACP ${method} timed out after ${timeoutMs ?? this.requestTimeoutMs}ms.`, {
            code: DSH_ACP_TIMEOUT_CODE,
            statusCode: 504,
            details: { method },
          }));
          this.retainLateReply(id, pending);
        }, timeoutMs ?? this.requestTimeoutMs),
        hooks: hooks ?? null,
        lateSettled: false,
      };
      this.pending.set(id, pending);
      this.writeFrame({ jsonrpc: '2.0', id, method, params });
    });
  }

  /** Sends one measured notification (no id, no reply expected). */
  notify(method: string, params?: unknown): void {
    if (!(DSH_ACP_NOTIFICATIONS as readonly string[]).includes(method)) {
      throw new AppError(
        `DSH ACP notification "${method}" is not part of the measured contract; refusing to send it.`,
        {
          code: DSH_ACP_METHOD_UNSUPPORTED_CODE,
          statusCode: 400,
          details: { method, supported: [...DSH_ACP_NOTIFICATIONS] },
        },
      );
    }
    this.requireUsable();
    this.writeFrame({ jsonrpc: '2.0', method: method as DshAcpNotification, params });
  }

  /** Answers one permission request with the construction-time decision (no bridge wired). */
  respondPermission(requestId: number | string, decision: DshPermissionDecision): void {
    this.respondToServerRequest(requestId, {
      outcome: { outcome: 'selected', optionId: decision },
    });
  }

  /**
   * Writes one result frame for a server request.
   *
   * Public because the approval bridge produces the result object (it names the
   * option id the request offered) while this layer owns the frame envelope.
   */
  respondToServerRequest(requestId: number | string, result: AnyRecord): void {
    this.writeFrame({ jsonrpc: '2.0', id: requestId, result });
  }

  /**
   * Ends the process group and rejects every pending request. Idempotent and
   * bounded by `graceMs`/`killMs`; a process already gone is a successful stop.
   */
  async stop(): Promise<ProcessGroupStopResult> {
    this.stopped ??= (async (): Promise<ProcessGroupStopResult> => {
      this.terminating = true;
      this.closed = true;
      this.failPending(new AppError('DSH ACP host was closed.', {
        code: DSH_ACP_CLOSED_CODE,
        statusCode: 409,
      }));
      try {
        this.child?.stdin.end();
      } catch {
        // Already closed.
      }
      const control = this.control;
      const result = control
        ? await stopProcessGroup(control, { graceMs: this.graceMs, killMs: this.killMs })
        : { groupEmpty: true, escalated: false, groupStop: false };
      if (result.groupEmpty && this.launch.hostCredentialDirectory !== null) {
        await rm(this.launch.hostCredentialDirectory, { recursive: true, force: true });
      }
      return result;
    })();
    return this.stopped;
  }

  private requireUsable(): void {
    if (this.closed) {
      throw new AppError('DSH ACP host is closed.', { code: DSH_ACP_CLOSED_CODE, statusCode: 409 });
    }
    if (this.exitReason !== null) {
      throw new AppError(`DSH ACP process is gone (${this.exitReason}).`, {
        code: DSH_ACP_EXITED_CODE,
        statusCode: 409,
      });
    }
    if (!this.child) {
      this.start();
    }
  }

  private writeFrame(frame: Record<string, unknown>): void {
    if (this.closed) {
      throw new AppError('DSH ACP host is closed.', { code: DSH_ACP_CLOSED_CODE, statusCode: 409 });
    }
    if (!this.child) this.start();
    try {
      this.child?.stdin.write(`${JSON.stringify(frame)}\n`);
    } catch {
      // A write after the process went away is dropped; the pending request is
      // rejected by the exit path, not by this throw.
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let frame: DshAcpInboundFrame;
    try {
      frame = JSON.parse(trimmed) as DshAcpInboundFrame;
    } catch {
      this.onProtocolError(`invalid JSON frame: ${trimmed.slice(0, 120)}`);
      return;
    }
    if (!isRecord(frame)) {
      this.onProtocolError('inbound frame is not an object');
      return;
    }

    const hasId = frame.id !== undefined && frame.id !== null;
    if (typeof frame.method === 'string') {
      if (hasId) {
        this.handleServerRequest(frame.id as number | string, frame.method, frame.params);
      } else if (frame.method === 'session/update') {
        const params = isRecord(frame.params) ? frame.params : null;
        const update = params && isRecord(params.update) ? params.update : undefined;
        if (update) {
          this.onUpdate?.({
            sessionId: readOptionalString(params?.sessionId) ?? undefined,
            update,
          });
        }
      }
      return;
    }

    if (!hasId) {
      this.onProtocolError('reply frame has no id');
      return;
    }
    const idNumber = typeof frame.id === 'number' ? frame.id : Number(frame.id);
    const pending = this.pending.get(idNumber);
    if (!pending) {
      this.onProtocolError(`reply for unknown id ${String(frame.id)}`);
      return;
    }
    this.pending.delete(idNumber);
    clearTimeout(pending.timer);

    if (pending.lateSettled) {
      // The window already rejected the caller; this is the agent's terminal
      // word on a turn the client had given up on. It is delivered, not dropped.
      try {
        pending.hooks?.onLateReply?.(frame.error
          ? { error: rpcErrorFor(pending.method, frame.error) }
          : { result: frame.result });
      } catch (failure) {
        this.onProtocolError(`late reply handler threw: ${(failure as Error).message}`);
      }
      return;
    }

    if (frame.error) {
      pending.reject(rpcErrorFor(pending.method, frame.error));
      return;
    }
    pending.resolve(frame.result);
  }

  /**
   * Answers one server request.
   *
   * `session/request_permission` is answered with the M2 default decision; any
   * other request is answered method-not-found as JSON-RPC requires, so a
   * missing optional handler never parks the agent on a reply it cannot get.
   */
  private handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): void {
    if (method === 'session/request_permission') {
      const request = isRecord(params) ? params as DshAcpPermissionRequest : {};
      if (this.permissionHandler) {
        this.permissionHandler(id, request, (result) => this.respondToServerRequest(id, result));
        return;
      }
      this.respondPermission(id, this.permissionDecision);
      return;
    }
    this.writeFrame({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  private handleExit(reason: string): void {
    if (this.exitReason !== null) return;
    this.exitReason = reason;
    this.failPending(new AppError(`DSH ACP process exited (${reason}).`, {
      code: DSH_ACP_EXITED_CODE,
      statusCode: 409,
    }));
    this.onExit?.(reason);
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(error);
      if (pending.lateSettled) {
        try {
          pending.hooks?.onLateReply?.({ error });
        } catch (failure) {
          this.onProtocolError(`late reply handler threw: ${(failure as Error).message}`);
        }
      }
    }
  }

  /**
   * Keeps a timed-out request addressable for its caller's late reply.
   *
   * The agent's terminal reply may arrive after the client's window fired (a
   * long turn, or the cancellation completing); dropping the id there is
   * exactly what hid a finished answer. A request with no hook keeps the old
   * behaviour: the caller asked for nothing after the timeout, so the entry is
   * forgotten.
   */
  private retainLateReply(id: number, pending: PendingRequest): void {
    if (!pending.hooks?.onLateReply) {
      this.pending.delete(id);
      return;
    }
    pending.lateSettled = true;
    this.pending.set(id, pending);
  }
}
