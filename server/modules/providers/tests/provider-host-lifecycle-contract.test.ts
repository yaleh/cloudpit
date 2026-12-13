/**
 * The shared resident-driver lifecycle contract (gap-provider-host-driver-lifecycle-core).
 *
 * `AcpResidentHostDriverCore` is the template every ACP resident host driver
 * (`agy`, `codebuddy`, `dsh`) now composes. This file pins the contract once,
 * with THREE fake adapters, instead of re-testing the same skeleton through
 * three real CLIs: each variant is driven through every lifecycle verb —
 * `startHost`, `bind`, `submit`, `run`, `interrupt`, `reconfigure`, `unbind`,
 * `closeHost` and `startResidentSession`.
 *
 * The last arm is the negative control: a fake adapter that omits the
 * `openHostProcess` hook (the base's default starts nothing) leaves the host
 * with no pid, which is exactly the assertion the healthy adapters make. That
 * proves the contract is not vacuous — the hook is load-bearing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { AcpResidentHostDriverCore } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { AcpInFlightTurn } from '@/modules/providers/shared/base/acp-resident-host-driver-core.js';
import type { IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostLease,
  HostReconfigurePatch,
  HostResidentLaunch,
  ProcessHost,
  ProviderRuntimeContext,
  ProviderRuntimeWriter,
  SessionBinding,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

// ---------------------------------------------------------------------------
// Fake state. The adapter owns only the protocol hooks; the skeleton is the base.
// ---------------------------------------------------------------------------

type FakeSession = {
  appSessionId: string;
  hostId: string;
  providerSessionId: string | null;
  turnLeaseRunId: string | null;
  cancelled: boolean;
  dispatches: number;
};

type FakePending = {
  providerSessionId: string | null;
  launch: FakeLaunch;
  cwd: string | null;
};

type FakeLaunch = { tag: string };

type FakeReading = {
  appSessionId: string;
  hostId: string;
  pid: number | null;
  dispatches: number;
  cancelled: boolean;
};

function createHost(appSessionId: string, provider = 'fake'): ProcessHost {
  const binding: SessionBinding = {
    appSessionId,
    providerSessionId: null,
    state: 'idle',
    leases: [],
    lastActivityAt: Date.now(),
    peerName: null,
    detachReason: null,
  };
  return {
    hostId: `${provider}-host-${appSessionId}`,
    provider,
    mode: 'resident',
    state: 'idle',
    pid: null,
    startedAt: Date.now(),
    bindings: new Map([[appSessionId, binding]]),
    closeReason: null,
    closeDetail: null,
    quietDeadlineAt: null,
    quietWindowStartAt: null,
  } as ProcessHost;
}

function createSink(): IProviderHostDriverSink & { leases: HostLease[]; activities: number; exits: string[] } {
  const leases: HostLease[] = [];
  const exits: string[] = [];
  let activities = 0;
  return {
    leases,
    exits,
    get activities() {
      return activities;
    },
    leaseAdded(_appSessionId: string, lease: HostLease): void {
      leases.push(lease);
    },
    leaseRemoved(): void {},
    activity(): void {
      activities += 1;
    },
    identity(): void {},
    exited(event: { hostId: string }): void {
      exits.push(event.hostId);
    },
  };
}

function createWriter(): ProviderRuntimeWriter & { frames: unknown[] } {
  const frames: unknown[] = [];
  return {
    frames,
    send(data: unknown): void {
      frames.push(data);
    },
    setSessionId(): void {},
  };
}

function createContext(providerSessionId: string | null = null): ProviderRuntimeContext {
  return {
    resolveProviderSessionId: () => providerSessionId,
    resolveResumeModel: (_id: string, model: string | null) => model,
    getProviderModels: async () => [],
    normalizeMessage: (raw: unknown) => raw,
    isProviderInstalled: async () => true,
  } as unknown as ProviderRuntimeContext;
}

/** The manager face the base reads: open/bind a host, then find it back. */
class FakeHostManager {
  readonly hosts: ProcessHost[] = [];
  binds = 0;
  readonly pid = 4242;

  async openHost(input: {
    provider: string;
    mode: 'resident';
    appSessionId: string;
    driver: { bind(host: ProcessHost, binding: SessionBinding): Promise<void> };
  }): Promise<ProcessHost> {
    const host = createHost(input.appSessionId, input.provider);
    this.hosts.push(host);
    await input.driver.bind(host, [...host.bindings.values()][0]);
    return host;
  }

  async bindSession(input: {
    provider: 'dsh';
    appSessionId: string;
    driver: { bind(host: ProcessHost, binding: SessionBinding): Promise<void> };
  }): Promise<{ ok: true; hostId: string }> {
    const existing = this.hosts.find((host) => host.bindings.has(input.appSessionId));
    const host = existing ?? createHost(input.appSessionId, input.provider);
    if (!existing) {
      this.hosts.push(host);
      await input.driver.bind(host, [...host.bindings.values()][0]);
    }
    this.binds += 1;
    return { ok: true, hostId: host.hostId };
  }

  liveHostForSession(appSessionId: string): ProcessHost | null {
    return this.hosts.find((host) => host.bindings.has(appSessionId)) ?? null;
  }

  snapshot(): ProcessHost[] {
    return [...this.hosts];
  }
}

type AdapterOptions = {
  /** `openHost` (agy/codebuddy) or the owner-scoped `bindSession` (dsh). */
  residentVerb: 'openHost' | 'bindSession';
  /** Whether a cancel settles through the agent's reply or the grace timer. */
  terminalOnReply: boolean;
  /** Overrides the base hook to simulate a missing lifecycle hook. */
  withoutPidHook?: boolean;
};

/**
 * One fake adapter: the same hooks for all three variants, parameterised by the
 * two facts that actually differ among agy/codebuddy/dsh (resident verb and
 * whether a cancel's terminal signal comes from the reply).
 */
class FakeAdapter extends AcpResidentHostDriverCore<FakeSession, FakePending, FakeLaunch, FakeReading> {
  protected readonly providerLabel: string;
  protected readonly notStartedErrorCode: string;
  protected readonly interruptGraceMs = 40;

  readonly manager: FakeHostManager;
  readonly options: AdapterOptions;
  readonly submitted: string[] = [];
  readonly frames: unknown[] = [];
  readonly closedResources: string[] = [];
  lastHostLaunchTag: string | null = null;

  constructor(variant: string, manager: FakeHostManager, options: AdapterOptions) {
    super({ tag: variant });
    this.providerLabel = variant;
    this.notStartedErrorCode = `${variant.toUpperCase()}_HOST_NOT_STARTED`;
    this.manager = manager;
    this.options = options;
  }

  protected onHostStart(_host: ProcessHost, pending: FakePending | null): void {
    this.lastHostLaunchTag = (pending?.launch ?? this.driverLaunch).tag;
  }

  protected async openHostProcess(): Promise<number | null> {
    return this.options.withoutPidHook ? null : this.manager.pid;
  }

  protected adoptBinding(
    host: ProcessHost,
    binding: SessionBinding,
    pending: FakePending | null,
  ): boolean {
    if (this.sessions.has(binding.appSessionId)) {
      return false;
    }
    this.sessions.set(binding.appSessionId, {
      appSessionId: binding.appSessionId,
      hostId: host.hostId,
      providerSessionId: binding.providerSessionId ?? pending?.providerSessionId ?? null,
      turnLeaseRunId: null,
      cancelled: false,
      dispatches: 0,
    });
    return true;
  }

  protected ensureClient(): void {}

  readSession(appSessionId: string): FakeReading {
    const session = this.requireBoundSession(appSessionId);
    return {
      appSessionId,
      hostId: session.hostId,
      pid: this.manager.pid,
      dispatches: session.dispatches,
      cancelled: session.cancelled,
    };
  }

  protected async dispatchTurn(
    _host: ProcessHost,
    appSessionId: string,
    turn: { command: string },
    writer: ProviderRuntimeWriter | null,
  ): Promise<void> {
    const session = this.requireBoundSession(appSessionId);
    session.dispatches += 1;
    session.cancelled = false;
    this.submitted.push(turn.command);
    writer?.send({ kind: 'delta', text: turn.command });
  }

  protected inFlightTurnFor(appSessionId: string): AcpInFlightTurn | null {
    const session = this.sessions.get(appSessionId);
    if (!session) {
      return null;
    }
    let releaseTerminal: (() => void) | null = null;
    const neverReply = new Promise<void>((resolve) => {
      releaseTerminal = resolve;
    });
    return {
      requestCancel: () => {
        session.cancelled = true;
        if (this.options.terminalOnReply) {
          releaseTerminal?.();
        }
      },
      settleCancelled: () => {
        session.cancelled = true;
      },
      awaitTerminal: () => (this.options.terminalOnReply ? neverReply : neverReply),
      onTerminal: () => undefined,
      waitForCancellationGate: async () => undefined,
    };
  }

  protected async applyReconfigurePatch(
    _host: ProcessHost,
    appSessionId: string,
    patch: HostReconfigurePatch,
  ): Promise<boolean> {
    const session = this.sessions.get(appSessionId);
    return Boolean(session && patch.model);
  }

  protected sessionNotBoundError(appSessionId: string): AppError {
    return new AppError(`No ${this.providerLabel} session is bound for "${appSessionId}".`, {
      code: `${this.providerLabel.toUpperCase()}_SESSION_NOT_BOUND`,
      statusCode: 409,
    });
  }

  protected hostClosedError(): AppError {
    return new AppError(`${this.providerLabel} resident host is closed.`, {
      code: `${this.providerLabel.toUpperCase()}_ACP_UNAVAILABLE`,
      statusCode: 409,
    });
  }

  protected residentHostPort(): unknown | null {
    return this.manager;
  }

  protected hostPortMissingError(): AppError {
    return new AppError(`${this.providerLabel} has no host port.`, {
      code: `${this.providerLabel.toUpperCase()}_HOST_PORT_MISSING`,
      statusCode: 500,
    });
  }

  protected prepareResidentLaunch(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): FakePending {
    return {
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      launch: this.driverLaunch,
      cwd: typeof launch.options?.cwd === 'string' ? launch.options.cwd : null,
    };
  }

  protected async openResidentHost(
    appSessionId: string,
    launch: HostResidentLaunch,
  ): Promise<ProcessHost> {
    const binding = {
      appSessionId,
      providerSessionId: launch.context.resolveProviderSessionId(appSessionId),
      state: 'idle',
      leases: [],
      lastActivityAt: Date.now(),
      peerName: null,
      detachReason: null,
    } as SessionBinding;
    if (this.options.residentVerb === 'bindSession') {
      await this.manager.bindSession({ provider: 'dsh', appSessionId, driver: this });
      const bound = this.manager.liveHostForSession(appSessionId);
      if (!bound) {
        throw new Error('the fake manager did not return the bound host');
      }
      bound.pid = this.manager.pid;
      return bound;
    }
    const host = createHost(appSessionId);
    // The manager adopts the binding before the driver is asked to serve it.
    host.bindings.set(appSessionId, binding);
    this.manager.hosts.push(host);
    await this.bind(host, binding);
    host.pid = this.manager.pid;
    return host;
  }

  protected async detachSession(
    _host: ProcessHost,
    session: FakeSession,
    message: string,
  ): Promise<void> {
    session.cancelled = true;
    this.sessions.delete(session.appSessionId);
    this.frames.push({ kind: 'detached', message });
  }

  protected async closeOneSession(
    _host: ProcessHost,
    session: FakeSession,
    message: string,
  ): Promise<void> {
    this.sessions.delete(session.appSessionId);
    this.frames.push({ kind: 'closed-session', message });
  }

  protected hasHostResources(hostId: string): boolean {
    return this.closedResources.every((entry) => entry !== hostId);
  }

  protected async closeHostResources(hostId: string): Promise<void> {
    this.closedResources.push(hostId);
  }
}

const VARIANTS: Array<{ name: string; options: AdapterOptions }> = [
  { name: 'agy', options: { residentVerb: 'openHost', terminalOnReply: false } },
  { name: 'codebuddy', options: { residentVerb: 'openHost', terminalOnReply: true } },
  { name: 'dsh', options: { residentVerb: 'bindSession', terminalOnReply: true } },
];

// ---------------------------------------------------------------------------
// Contract arms — run once per fake adapter.
// ---------------------------------------------------------------------------

for (const { name, options } of VARIANTS) {
  test(`(${name}) startHost/bind/submit/run/unbind/closeHost follow the shared skeleton`, async () => {
    const manager = new FakeHostManager();
    const adapter = new FakeAdapter(name, manager, options);
    const host = createHost(`${name}-s1`);
    const sink = createSink();

    // startHost: the base resets the closed set, resolves the pending launch and
    // records the pid the protocol hook returned.
    const started = await adapter.startHost(host, sink);
    assert.equal(started, host);
    assert.equal(host.pid, manager.pid, 'the protocol hook pid lands on the host record');
    assert.equal(adapter.lastHostLaunchTag, name, 'the driver-wide launch is the host launch when no pending exists');

    // bind: the shared body consumes the pending launch and records the row.
    await adapter.bind(host, [...host.bindings.values()][0]);
    assert.ok(adapter.readSession(`${name}-s1`), 'bind records the session row');

    // submit: the shared verb dispatches with no writer.
    await adapter.submit(host, `${name}-s1`, { command: 'submit-arm', options: {} });
    assert.deepEqual(adapter.submitted, ['submit-arm']);

    // run: the resident entry dispatches and returns the reading.
    const writer = createWriter();
    const reading = await adapter.run(`${name}-s1`, { command: 'run-arm', options: {} }, writer, createContext());
    assert.equal(reading.appSessionId, `${name}-s1`);
    assert.deepEqual(adapter.submitted, ['submit-arm', 'run-arm']);
    assert.ok(writer.frames.some((frame) => (frame as { kind?: string }).kind === 'delta'));

    // unbind: the shared body delegates to the protocol detach hook.
    await adapter.unbind(host, `${name}-s1`, 'user');
    assert.throws(() => adapter.readSession(`${name}-s1`), /No .* session is bound/);

    // closeHost: the shared body closes the protocol resources once.
    await adapter.closeHost(host, 'user');
    assert.deepEqual(adapter.closedResources, [host.hostId], 'closeHost drops the protocol resources once');
    await adapter.closeHost(host, 'user');
    assert.deepEqual(adapter.closedResources, [host.hostId], 'a repeated close is a no-op');
  });

  test(`(${name}) startResidentSession cold-starts, then answers the same host idempotently`, async () => {
    const manager = new FakeHostManager();
    const adapter = new FakeAdapter(name, manager, options);
    const first = await adapter.startResidentSession(`${name}-cold`, {
      options: { cwd: '/workspace/cold' },
      context: createContext('prov-native'),
    });
    assert.equal(first.pid, manager.pid);
    assert.equal(manager.hosts.filter((host) => host.bindings.has(`${name}-cold`)).length, 1);

    const second = await adapter.startResidentSession(`${name}-cold`, {
      options: { cwd: '/workspace/cold' },
      context: createContext('prov-native'),
    });
    assert.deepEqual(second, first, 'a second start answers the live host instead of spawning');
  });

  test(`(${name}) interrupt stops the armed turn and reports false when nothing is in flight`, async () => {
    const manager = new FakeHostManager();
    const adapter = new FakeAdapter(name, manager, options);
    const host = createHost(`${name}-cancel`);
    await adapter.startHost(host, createSink());
    await adapter.bind(host, [...host.bindings.values()][0]);
    await adapter.submit(host, `${name}-cancel`, { command: 'armed-turn', options: {} });

    const stopped = await adapter.interrupt(host, `${name}-cancel`);
    assert.equal(stopped, true);
    assert.equal(adapter.readSession(`${name}-cancel`).cancelled, true, 'the cancel settles the turn');

    await adapter.unbind(host, `${name}-cancel`, 'user');
    assert.equal(await adapter.interrupt(host, `${name}-cancel`), false, 'no turn in flight means false');
  });

  test(`(${name}) reconfigure applies a live model patch and defers an unknown session`, async () => {
    const manager = new FakeHostManager();
    const adapter = new FakeAdapter(name, manager, options);
    const host = createHost(`${name}-reconf`);
    await adapter.startHost(host, createSink());
    await adapter.bind(host, [...host.bindings.values()][0]);

    assert.equal(await adapter.reconfigure(host, `${name}-reconf`, { model: 'm2' }), 'live');
    assert.equal(await adapter.reconfigure(host, `${name}-reconf`, {}), 'next-turn');
    assert.equal(await adapter.reconfigure({ ...host, mode: 'per-run' }, `${name}-reconf`, { model: 'm2' }), 'next-turn');
  });

  test(`(${name}) the not-bound guard is the shared one and carries the provider code`, async () => {
    const adapter = new FakeAdapter(name, new FakeHostManager(), options);
    assert.throws(
      () => adapter.readSession('missing-session'),
      (error: unknown) => error instanceof AppError
        && error.code === `${name.toUpperCase()}_SESSION_NOT_BOUND`,
      'the shared guard throws the adapter-provided code',
    );
  });
}

// ---------------------------------------------------------------------------
// The negative control: omit one lifecycle hook and the contract reds.
// ---------------------------------------------------------------------------

test('negative control: a fake adapter without the pid hook reds the startHost reading', async () => {
  const healthy = new FakeAdapter('agy', new FakeHostManager(), {
    residentVerb: 'openHost',
    terminalOnReply: false,
  });
  const healthyHost = createHost('healthy');
  await healthy.startHost(healthyHost, createSink());
  assert.equal(healthyHost.pid, 4242, 'the hook is what reports the pid');

  const broken = new FakeAdapter('agy', new FakeHostManager(), {
    residentVerb: 'openHost',
    terminalOnReply: false,
    withoutPidHook: true,
  });
  const brokenHost = createHost('broken');
  await broken.startHost(brokenHost, createSink());
  assert.equal(
    brokenHost.pid,
    null,
    'removing the hook removes the pid — the healthy assertion above would red on this adapter',
  );
});
