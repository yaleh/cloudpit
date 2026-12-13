/**
 * The DSH host-process seam: owner admission, one `dsh --profile acp` process
 * per owner-scoped host, the guarded wire entry and process-group teardown.
 *
 * WHY THIS IS ITS OWN FILE. `DshHostDriver.startHost` is the one lifecycle verb
 * the driver owns end to end (the base's `startHost` cannot express the
 * owner-scoped profile admission or the multiplexed host record). Its bodies —
 * admission, launch-fact resolution, process construction, the guarded
 * `requestAcp` and the group stop — are about the PROCESS, not about any
 * conversation, while the facade after this task owns the conversation hooks.
 * Splitting them keeps the facade a facade.
 *
 * WHAT STAYS BEHIND. Conversation state and the turn watchdog stay on the
 * driver; this module is handed the maps it must read and the exit/update
 * callbacks the process must reach.
 */
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { ProcessHost } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  DSH_HOST_NOT_FOUND_CODE,
  type DshHostDriverLaunchOptions,
  type DshHostEntry as HostEntry,
} from './driver-contracts.js';
import {
  DshAcpHost,
  prepareDshAcpLaunch,
  type DshAcpPermissionRequest,
  type DshAcpProfileSnapshot,
  type DshPermissionDecision,
  type DshPermissionResponder,
} from './host.js';
import type { DshPermissionBridge } from './approval-bridge.js';

/** What the host seam needs from the driver that owns the maps. */
export type DshHostLifecycleDeps = {
  dshHome: string;
  readProfile: ((ownerUserId: number) => DshAcpProfileSnapshot) | null;
  driverLaunch: DshHostDriverLaunchOptions;
  requestTimeoutMs: number;
  promptIdleTimeoutMs: number | undefined;
  promptCeilingMs: number | undefined;
  permissionDecision: DshPermissionDecision;
  explicitPermissionDecision: boolean;
  permissions: DshPermissionBridge;
  hosts: Map<string, HostEntry>;
  hostIdByAppSession: Map<string, string>;
  closedHostIds: Set<string>;
  clearClosedHost(hostId: string): void;
  /** Routes one `session/update` to the conversation that owns it. */
  onUpdate(hostId: string, params: { sessionId?: string; update?: Record<string, unknown> }): void;
  /** Settles every conversation of a host whose process exited. */
  onExit(hostId: string, reason: string): void;
};

/** Starts the one process behind `host`, or returns the process already started for it. */
export async function startDshHost(
  deps: DshHostLifecycleDeps,
  host: ProcessHost,
  sink: IProviderHostDriverSink,
): Promise<ProcessHost> {
  deps.clearClosedHost(host.hostId);
  for (const appSessionId of host.bindings.keys()) {
    deps.hostIdByAppSession.set(appSessionId, host.hostId);
  }
  const existing = deps.hosts.get(host.hostId);
  if (existing) {
    existing.host = host;
    existing.sink = sink;
    host.pid = existing.process.pid;
    return host;
  }

  const scopeKey = host.scopeKey;
  const ownerMatch = typeof scopeKey === 'string' ? /^dsh-user:([1-9][0-9]*)$/.exec(scopeKey) : null;
  if (!ownerMatch || !deps.readProfile) {
    throw new AppError('DSH host start requires an owner-scoped profile source.', {
      code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409,
    });
  }
  const ownerId = Number(ownerMatch[1]);
  if (!Number.isSafeInteger(ownerId)) {
    throw new AppError('DSH host owner scope is invalid.', { code: 'DSH_SESSION_OWNER_REQUIRED', statusCode: 409 });
  }
  const profile = deps.readProfile(ownerId);
  const facts = await prepareDshAcpLaunch({
    dshHome: profile.dshHome || deps.dshHome,
    profile,
    command: deps.driverLaunch.command,
    commandArgs: deps.driverLaunch.commandArgs,
    env: deps.driverLaunch.env,
    patchPath: deps.driverLaunch.patchPath,
  });
  const process = new DshAcpHost({
    launch: facts,
    requestTimeoutMs: deps.requestTimeoutMs,
    promptIdleTimeoutMs: deps.promptIdleTimeoutMs,
    promptCeilingMs: deps.promptCeilingMs,
    permissionDecision: deps.permissionDecision,
    // An explicit construction-time decision means "do not ask" (the M2 test
    // seam); otherwise every request goes through the approval bridge.
    ...(deps.explicitPermissionDecision
      ? {}
      : {
        permissionHandler: (
          requestId: number | string,
          request: DshAcpPermissionRequest,
          respond: DshPermissionResponder,
        ) => deps.permissions.handlePermissionRequest(host.hostId, requestId, request, respond),
      }),
    onUpdate: (params) => deps.onUpdate(host.hostId, params),
    onExit: (reason) => deps.onExit(host.hostId, reason),
  });

  try {
    process.start();
    await process.initialize();
  } catch (error) {
    await process.stop();
    throw error;
  }

  deps.hosts.set(host.hostId, { host, process, sink, ownerUserId: ownerId });
  host.pid = process.pid;
  return host;
}

/**
 * The guarded wire entry: typed verbs use it, and anything outside the
 * measured method list is refused by `DshAcpHost.request` before a frame is
 * written.
 */
export async function requestDshAcp(
  deps: Pick<DshHostLifecycleDeps, 'hosts'>,
  hostId: string,
  method: string,
  params?: unknown,
): Promise<unknown> {
  const entry = deps.hosts.get(hostId);
  if (!entry) {
    throw new AppError(`No live DSH ACP host "${hostId}".`, {
      code: DSH_HOST_NOT_FOUND_CODE,
      statusCode: 409,
    });
  }
  return entry.process.request(method, params);
}

/** The live host record serving an application session, or null. */
export function liveDshHost(
  deps: Pick<DshHostLifecycleDeps, 'hosts' | 'hostIdByAppSession' | 'closedHostIds'>,
  appSessionId: string,
): ProcessHost | null {
  const hostId = deps.hostIdByAppSession.get(appSessionId);
  const entry = hostId ? deps.hosts.get(hostId) : undefined;
  if (!entry || deps.closedHostIds.has(entry.host.hostId)) return null;
  return entry.process.isAlive() ? entry.host : null;
}

/** Ends the process group; only after every conversation is closed. */
export async function closeDshHostResources(
  deps: Pick<DshHostLifecycleDeps, 'hosts'>,
  hostId: string,
): Promise<void> {
  const entry = deps.hosts.get(hostId);
  deps.hosts.delete(hostId);
  await entry?.process.stop();
}
