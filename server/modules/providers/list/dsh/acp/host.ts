import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';

import {
  AcpConnectionBase,
  type AcpInboundFrame,
  type AcpPendingRequest,
} from '@/modules/providers/shared/base/acp-connection.js';
import {
  spawnAcpTransport,
  startAcpProcess,
  type AcpLaunch,
  type AcpTransport,
} from '@/modules/providers/shared/base/acp-transport.js';
import type { ProcessGroupStopResult } from '@/modules/providers/shared/base/process-group-control.js';
import type { AnyRecord } from '@/shared/types.js';
import { AppError, isRecord, readOptionalString } from '@/shared/utils.js';

import {
  DSH_CLIENT_CAPABILITIES,
  type DshAcpPermissionRequest,
} from './permission-bridge.js';
import {
  DSH_ACP_PROMPT_TIMEOUT_CODE,
  DshPromptWatchdog,
  readDshPromptSessionId,
  resolveDshPromptCeilingMs,
  resolveDshPromptIdleTimeoutMs,
  type DshAcpRequestOptions,
} from './prompt-watchdog.js';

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
/** The one code every request deadline carries; a prompt adds `details.mode`. */
export const DSH_ACP_TIMEOUT_CODE = DSH_ACP_PROMPT_TIMEOUT_CODE;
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

type PendingRequest = AcpPendingRequest & {
  /** The fixed request timer; null when a prompt watchdog owns the deadline. */
  timer: NodeJS.Timeout | null;
  /** Progress-aware deadline for a `session/prompt`; null for a fixed-timer request. */
  watchdog: DshPromptWatchdog | null;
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
  /** Per-request ceiling for control requests; defaults to two minutes. */
  requestTimeoutMs?: number;
  /**
   * Idle window for `session/prompt`: a turn silent for longer is presumed
   * dead. Defaults to `DSH_ACP_PROMPT_IDLE_TIMEOUT_MS`, then 120 s.
   */
  promptIdleTimeoutMs?: number;
  /**
   * No-progress ceiling for `session/prompt`: a turn with no completed/failed
   * tool call for longer is cut. Defaults to `DSH_ACP_PROMPT_CEILING_MS`,
   * then ten minutes.
   */
  promptCeilingMs?: number;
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
 * Records the spawned process identity beside its per-host credentials.
 *
 * DSH-specific: only this host materialises a credential directory per
 * process, and the owner file is what lets a later launch tell an orphan (a
 * dead pid, or a reused pid whose start ticks differ) from a live host.
 */
function recordHostCredentialOwner(facts: DshAcpLaunchFacts, pid: number | undefined): void {
  if (facts.hostCredentialDirectory === null || typeof pid !== 'number') return;
  const startTicks = processStartTicks(pid);
  if (startTicks === null) return;
  try {
    writeFileSync(
      path.join(facts.hostCredentialDirectory, 'owner.json'),
      `${JSON.stringify({ pid, startTicks })}\n`,
      { encoding: 'utf8', mode: 0o600, flag: 'wx' },
    );
  } catch {
    console.warn('[DshAcpHost] could not record the credential process identity; orphan cleanup will preserve it');
  }
}

/**
 * Builds the shared process-group transport for the measured DSH launch.
 *
 * The launch facts — exact package specifier, `--profile acp`, the
 * `compression:none` overlay and the per-host credential paths — stay DSH's
 * own; the spawn/readline/exit machine and its process-group ownership are the
 * ones every ACP learner uses.
 */
function createDshAcpTransport(facts: DshAcpLaunchFacts, launch: AcpLaunch): AcpTransport {
  return spawnAcpTransport(launch, (options) => {
    const process = startAcpProcess(options, { command: facts.command, args: facts.args });
    recordHostCredentialOwner(facts, process.pid);
    return process;
  });
}

/**
 * One long-lived ACP process: the shared JSON-RPC envelope plus DSH's own wire.
 *
 * The process group, NDJSON framing, request correlation, server-request
 * dispatch and exit/close machine come from `AcpConnectionBase`; what stays
 * here is what the measured DSH contract adds on top — the exact launch facts,
 * the `compression:none` overlay and per-host credentials, the verified method
 * and notification whitelists, `session/update` routing, and the permission
 * request decision. Spawning stays explicit (`start()`) so a caller can build
 * the object, assert its launch facts, and only then let the process exist.
 */
export class DshAcpHost extends AcpConnectionBase<AcpLaunch, PendingRequest> {
  private readonly launchFacts: DshAcpLaunchFacts;
  private readonly promptIdleTimeoutMs: number;
  private readonly promptCeilingMs: number;
  private readonly permissionDecision: DshPermissionDecision;
  private readonly permissionHandler?: DshAcpHostOptions['permissionHandler'];
  private readonly onUpdate?: DshAcpHostOptions['onUpdate'];
  private stopped: Promise<ProcessGroupStopResult> | null = null;
  private stopReading: ProcessGroupStopResult | null = null;

  constructor(options: DshAcpHostOptions) {
    const facts = options.launch;
    super({
      providerName: 'DSH',
      errorCodePrefix: 'DSH',
      // This layer calls the object a host; keep its sentences verbatim.
      connectionLabel: 'DSH ACP host',
      createTransport: (launch) => createDshAcpTransport(facts, launch),
      launch: {
        command: facts.command,
        args: facts.args,
        env: facts.env,
        graceMs: options.graceMs,
        killMs: options.killMs,
      },
      requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      onProtocolError: options.onProtocolError ?? (() => {}),
    });
    this.launchFacts = facts;
    // A caller that tuned the fixed request ceiling keeps an equivalent
    // silence bound unless it names a prompt idle window (or the env does).
    this.promptIdleTimeoutMs = resolveDshPromptIdleTimeoutMs(
      options.promptIdleTimeoutMs,
      process.env,
      this.requestTimeoutMs,
    );
    this.promptCeilingMs = resolveDshPromptCeilingMs(options.promptCeilingMs);
    this.permissionDecision = options.permissionDecision ?? 'reject-once';
    this.permissionHandler = options.permissionHandler;
    this.onUpdate = options.onUpdate;
    if (options.onExit) {
      this.onExit(options.onExit);
    }
    // `session/request_permission` is this learner's own server request; every
    // other method is answered method-not-found by the shared envelope.
    this.onServerRequest((id, method, params) => {
      if (method !== 'session/request_permission') return false;
      const request = isRecord(params) ? params as DshAcpPermissionRequest : {};
      if (this.permissionHandler) {
        this.permissionHandler(id, request, (result) => this.respondToServerRequest(id, result));
        return true;
      }
      this.respondPermission(id, this.permissionDecision);
      return true;
    });
  }

  /** Starts the child as its own process-group leader. Idempotent. */
  start(): void {
    this.requireUsable();
  }

  /**
   * Sends `initialize` and records its result.
   *
   * `clientCapabilities` is the measured empty object, frozen in
   * `permission-bridge.ts`: this client delegates neither terminal nor
   * filesystem access, and the agent never asked for either.
   */
  async initialize(params: Record<string, unknown> = {}): Promise<unknown> {
    return super.initialize({ clientCapabilities: { ...DSH_CLIENT_CAPABILITIES }, ...params });
  }

  /**
   * Sends one measured request.
   *
   * Anything outside {@link DSH_VERIFIED_ACP_METHODS} is refused here, before
   * `writeFrame`, so an unsupported call can never reach the server.
   *
   * `session/prompt` answers only when the whole turn ends, so unless the
   * caller passes an explicit fixed `timeoutMs` it is armed with the
   * progress-aware watchdog. Every other verb keeps the fixed ceiling: a late
   * control reply is not "progress" and must fail on its own deadline.
   *
   * `hooks.onLateReply` opts the request into late-reply retention: when its
   * window fires the caller is rejected as before, but the id stays in the
   * pending map so the terminal frame is delivered to the hook rather than
   * reported as an unknown id.
   */
  request(
    method: string,
    params?: unknown,
    options: number | DshAcpRequestOptions = {},
    hooks?: DshAcpRequestHooks,
  ): Promise<unknown> {
    assertDshVerifiedAcpMethod(method);
    this.requireUsable();
    const settings: DshAcpRequestOptions = typeof options === 'number'
      ? { timeoutMs: options }
      : options;
    const id = this.nextRequestId;
    this.nextRequestId += 1;
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = {
        method,
        resolve,
        reject,
        timer: null,
        watchdog: null,
        hooks: hooks ?? null,
        lateSettled: false,
      };
      this.pending.set(id, pending);
      const watchdogEligible = method === 'session/prompt' && settings.timeoutMs === undefined;
      if (watchdogEligible) {
        const watchdog = new DshPromptWatchdog({
          sessionId: settings.progressSessionId ?? readDshPromptSessionId(params),
          idleMs: settings.idleTimeoutMs ?? this.promptIdleTimeoutMs,
          ceilingMs: settings.ceilingMs ?? this.promptCeilingMs,
          onTimeout: (error) => {
            pending.reject(error);
            this.retainLateReply(id, pending);
          },
        });
        pending.watchdog = watchdog;
        watchdog.start();
      } else {
        const timeoutMs = settings.timeoutMs ?? this.requestTimeoutMs;
        pending.timer = setTimeout(() => {
          pending.reject(new AppError(`DSH ACP ${method} timed out after ${timeoutMs}ms.`, {
            code: DSH_ACP_TIMEOUT_CODE,
            statusCode: 504,
            details: { method },
          }));
          this.retainLateReply(id, pending);
        }, timeoutMs);
      }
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
    super.notify(method, params);
  }

  /** Answers one permission request with the construction-time decision (no bridge wired). */
  respondPermission(requestId: number | string, decision: DshPermissionDecision): void {
    this.respondToServerRequest(requestId, {
      outcome: { outcome: 'selected', optionId: decision },
    });
  }

  /**
   * Ends the process group and rejects every pending request. Idempotent and
   * bounded by `graceMs`/`killMs`; a process already gone is a successful stop.
   *
   * The process-group reading is the shared transport's; DSH's own post-stop
   * step is dropping a credential directory whose host is gone.
   */
  async stop(): Promise<ProcessGroupStopResult> {
    this.stopped ??= (async (): Promise<ProcessGroupStopResult> => {
      await this.close();
      const result = this.stopReading
        ?? { groupEmpty: true, escalated: false, groupStop: false };
      if (result.groupEmpty && this.launchFacts.hostCredentialDirectory !== null) {
        await rm(this.launchFacts.hostCredentialDirectory, { recursive: true, force: true });
      }
      return result;
    })();
    return this.stopped;
  }

  /** Keeps what the shared transport reported when it ended the process group. */
  protected async terminateTransport(): Promise<void> {
    const transport = this.takeTransport();
    await transport?.terminate();
    this.stopReading = transport?.stopReading?.() ?? null;
  }

  /** Provider seam: routes this conversation's `session/update` notifications. */
  protected observeInboundFrame(frame: AcpInboundFrame, hasId: boolean): void {
    if (hasId || frame.method !== 'session/update') {
      return;
    }
    const params = isRecord(frame.params) ? frame.params : null;
    const update = params && isRecord(params.update) ? params.update : undefined;
    const sessionId = readOptionalString(params?.sessionId) ?? null;
    if (update) {
      this.onUpdate?.({
        sessionId: sessionId ?? undefined,
        update,
      });
      this.observeProgress(sessionId, update);
    }
  }

  /** Provider seam: clears the deadline and settles one reply. */
  protected settleReply(pending: PendingRequest, frame: AcpInboundFrame): void {
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.watchdog?.stop();

    if (pending.lateSettled) {
      // The window already rejected the caller; this is the agent's terminal
      // word on a turn the client had given up on. It is delivered, not dropped.
      this.deliverLateReply(pending, frame);
      return;
    }

    if (frame.error) {
      pending.reject(rpcErrorFor(pending.method, frame.error));
      return;
    }
    pending.resolve(frame.result);
  }

  /** Provider seam: clears the deadline and rejects the entry on close/exit. */
  protected abandonPending(pending: PendingRequest, error: Error): void {
    if (pending.timer !== null) clearTimeout(pending.timer);
    pending.watchdog?.stop();
    pending.reject(error);
    if (pending.lateSettled) {
      this.runLateReplyHook(pending, { error });
    }
  }

  /** Hands one late terminal frame to the caller's hook, isolating a throwing handler. */
  private deliverLateReply(pending: PendingRequest, frame: AcpInboundFrame): void {
    this.runLateReplyHook(pending, frame.error
      ? { error: rpcErrorFor(pending.method, frame.error) }
      : { result: frame.result });
  }

  private runLateReplyHook(
    pending: PendingRequest,
    settlement: { result?: unknown; error?: Error },
  ): void {
    try {
      pending.hooks?.onLateReply?.(settlement);
    } catch (failure) {
      this.onProtocolError(`late reply handler threw: ${(failure as Error).message}`);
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

  /**
   * Feeds one `session/update` to every in-flight prompt watchdog.
   *
   * Each watchdog ignores frames for a session other than its own, so a
   * multiplexed process's traffic for one conversation cannot renew another
   * conversation's turn.
   */
  private observeProgress(sessionId: string | null, update: Record<string, unknown>): void {
    for (const pending of this.pending.values()) {
      pending.watchdog?.observe(sessionId, update);
    }
  }
}
