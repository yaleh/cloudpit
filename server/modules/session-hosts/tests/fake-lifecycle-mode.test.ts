/**
 * Change-impact budget experiment: a *fake* lifecycle mode / resident-UI policy
 * variant, loaded through the production seams, with no production behaviour
 * change.
 *
 * The subject is the seam report this task measures, not a new provider. The
 * same lifecycle machinery every real provider uses (`createSessionHostManager`,
 * `providerCapabilitiesService.declareRuntimeProviderCapabilities`) is loaded
 * once with a fake declaration and a pair of policy values no shipped provider
 * uses:
 *
 *   - fake `resident` policy: `supersedeOnNewTurn: true`,
 *     `closeWhenLeasesEmpty: true` — the *inverse* of
 *     `DEFAULT_RESIDENT_POLICY` (`false`/`false`), so a reading that comes out
 *     right cannot be the shipped policy answering by accident;
 *   - fake `per-run` policy: `supersedeOnNewTurn: false`,
 *     `closeWhenLeasesEmpty: false` — likewise the inverse of
 *     `DEFAULT_PER_RUN_POLICY` (`true`/`true`).
 *
 * Nothing here spawns a provider, opens a socket, or touches the database: the
 * host driver counts its `startHost` calls and holds the sink, so "opened" is a
 * reading the criterion produces rather than infers. The fake id is declared
 * through the runtime capability registry — the seam built for providers that
 * are deliberately outside `LLMProvider` (the debug agent) — so the production
 * capability table does not gain a row and a fresh process cannot see it.
 *
 * The Shell/badge policy arm reads a *descriptor-shaped fixture row*: the
 * production view decides the closed tab and its notice from the
 * `residentUiPolicy` data (`src/modules/project-workspace/WorkspaceMain.tsx`),
 * so the fake variant is one more value of that field, not a new branch. A
 * source-parity assertion below pins that the view really reads the field and
 * names no provider.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { createSessionHostManager } from '@/modules/session-hosts/index.js';
import type { SessionHostManager } from '@/modules/session-hosts/index.js';
import { providerCapabilitiesService } from '@/modules/providers/index.js';
import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type {
  HostCloseReason,
  HostLease,
  LLMProvider,
  LifecyclePolicy,
  ProcessHost,
  RuntimeProviderCapabilities,
} from '@/shared/types.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../../');

// ---------------------------
//----------------- THE FAKE LIFECYCLE DECLARATION ------------
/**
 * A provider id no build ships.
 *
 * Deliberately not in `LLMProvider` and not in `PROVIDER_CAPABILITIES`: the
 * registry's own docs call out the debug agent as the precedent for a provider
 * that is stated at runtime instead of widening the union. The manager's
 * signatures still type a provider as `LLMProvider`; the cast is the same one
 * `debug-agent.provider.ts` makes for its own runtime id, and it is confined to
 * this fixture.
 */
const FAKE_PROVIDER_ID = 'fixture-lifecycle';
const FAKE_PROVIDER = FAKE_PROVIDER_ID as LLMProvider;

/** The runtime declaration the criterion installs, and then reads back. */
const FAKE_RUNTIME_CAPABILITIES: RuntimeProviderCapabilities = {
  provider: FAKE_PROVIDER_ID,
  lifecycleModes: ['per-run', 'resident'],
  defaultLifecycleMode: 'resident',
  multiplexedHost: false,
  residentFeatures: {
    interruptKeepsProcess: true,
    liveReconfigure: ['model', 'permissionMode'],
    unattendedTurns: false,
    addressable: true,
    inputWhileBusy: true,
    cancelQueuedInput: true,
    backgroundTasks: true,
    authoritativeLeases: false,
    remoteControl: false,
  },
};

/**
 * The fake resident policy — both knobs opposite the shipped resident policy.
 *
 * A resident host that supersedes on the next turn and closes as soon as the
 * lease union is empty is not a combination any provider ships. If the manager
 * ignored the injected policy, the supersede arm below would find the first
 * host still open and the empty-lease arm would leave it idle instead of
 * closed.
 */
const FAKE_RESIDENT_POLICY: LifecyclePolicy = {
  supersedeOnNewTurn: true,
  closeWhenLeasesEmpty: true,
  quietCeilingMs: 60_000,
};

/** The fake per-run policy — both knobs opposite the shipped per-run policy. */
const FAKE_PER_RUN_POLICY: LifecyclePolicy = {
  supersedeOnNewTurn: false,
  closeWhenLeasesEmpty: false,
  quietCeilingMs: 60_000,
};

/**
 * The fake resident-UI row, shaped like the production descriptor's policy half.
 *
 * `residentUiPolicy` is the typed data the workspace reads to decide the Shell
 * tab and its notice; this row is the *test variant* of that data, not a new
 * field and not a provider-name branch.
 */
type FakeResidentUiPolicy = { shell: 'closed' | 'open'; notice: 'shown' | 'hidden' };

type FakeDescriptorPolicyRow = {
  provider: string;
  residentUiPolicy: FakeResidentUiPolicy;
};

const FAKE_RESIDENT_UI_ROW: FakeDescriptorPolicyRow = {
  provider: FAKE_PROVIDER_ID,
  residentUiPolicy: { shell: 'closed', notice: 'shown' },
};

const FAKE_PER_RUN_UI_ROW: FakeDescriptorPolicyRow = {
  provider: `${FAKE_PROVIDER_ID}-per-run`,
  residentUiPolicy: { shell: 'open', notice: 'hidden' },
};

/** The row a session with no descriptor (or another session) reads: keep the tab. */
const NO_RESIDENT_UI_POLICY: FakeResidentUiPolicy = { shell: 'open', notice: 'hidden' };

/**
 * The resident-UI policy, read from the descriptor-shaped row exactly the way
 * the production view reads it: `mode === 'resident' ? row?.residentUiPolicy :
 * 'keep the tab'`.
 */
function resolveUiPolicy(row: FakeDescriptorPolicyRow | undefined, mode: string): FakeResidentUiPolicy {
  return mode === 'resident' && row ? row.residentUiPolicy : NO_RESIDENT_UI_POLICY;
}

/** The Shell decision half of the policy (disabled tab). */
function shellClosedFor(row: FakeDescriptorPolicyRow | undefined, mode: string): boolean {
  return resolveUiPolicy(row, mode).shell === 'closed';
}

/** The badge/notice decision half of the policy (the sr-only resident notice). */
function noticeShownFor(row: FakeDescriptorPolicyRow | undefined, mode: string): boolean {
  return resolveUiPolicy(row, mode).notice === 'shown';
}

// ---------------------------
//----------------- THE FAKE HOST DRIVER ------------
/**
 * A driver that starts nothing and reports what the manager asked of it.
 *
 * `startHostCalls` proves the criterion reached the real `bindSession`/
 * `openHost` path; `closeReasons` is the manager's own close vocabulary, which
 * is what the policy arms assert on; `sink` is held because leases are reported
 * by the driver, never written into the manager from outside.
 */
type FakeHostDriver = IProviderHostDriver & {
  startHostCalls: number;
  closeReasons: HostCloseReason[];
  sink: IProviderHostDriverSink | null;
};

function createFakeHostDriver(): FakeHostDriver {
  const driver: FakeHostDriver = {
    startHostCalls: 0,
    closeReasons: [],
    sink: null,
    multiplexedHost: false,
    async startHost(host: ProcessHost, sink: IProviderHostDriverSink): Promise<ProcessHost> {
      driver.startHostCalls += 1;
      driver.sink = sink;
      return host;
    },
    async bind(): Promise<void> {},
    async submit(): Promise<void> {},
    async interrupt(): Promise<boolean> {
      return false;
    },
    async reconfigure(): Promise<'live' | 'next-turn'> {
      return 'live';
    },
    async unbind(): Promise<void> {},
    async closeHost(_host: ProcessHost, reason: HostCloseReason): Promise<void> {
      driver.closeReasons.push(reason);
    },
  };
  return driver;
}

/** A manager whose clock and deadlines are values this criterion owns. */
function createFakeManager(): SessionHostManager {
  let clock = 1_700_000_000_000;
  return createSessionHostManager({
    now: () => {
      clock += 1;
      return clock;
    },
    // Nothing in this criterion waits: the quiet ceiling is armed but never
    // reached, so a real timer would only keep the process alive for nothing.
    scheduler: { schedule: () => () => {} },
    residentPolicy: FAKE_RESIDENT_POLICY,
    perRunPolicy: FAKE_PER_RUN_POLICY,
    createHostId: (() => {
      let n = 0;
      return () => `fixture-host-${(n += 1)}`;
    })(),
    createRunId: (() => {
      let n = 0;
      return () => `fixture-run-${(n += 1)}`;
    })(),
  });
}

/** Reads the one host a fresh manager should have opened, or fails loudly. */
function onlyHost(manager: SessionHostManager): ProcessHost {
  const hosts = manager.snapshot();
  assert.equal(hosts.length, 1, `expected exactly one host, saw ${hosts.length}`);
  return hosts[0];
}

/** The lease kinds a host's first binding holds, in the order the manager keeps them. */
function leaseKinds(host: ProcessHost): string[] {
  const binding = [...host.bindings.values()][0];
  return binding.leases.map((lease: HostLease) => lease.kind);
}

// ---------------------------
//----------------- FAKE MODE / POLICY READINGS ------------
test('(AC1) the fake lifecycle declaration is read back through the production capability registry', () => {
  // Before the declaration the id is a provider nobody stated: absent modes,
  // and the conservative default every unknown id gets. This is the reading a
  // fresh process has (asserted again over a child process below).
  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes(FAKE_PROVIDER_ID), []);
  assert.equal(providerCapabilitiesService.resolveDefaultLifecycleMode(FAKE_PROVIDER_ID), 'per-run');
  assert.equal(providerCapabilitiesService.getRuntimeProviderCapabilities(FAKE_PROVIDER_ID), undefined);

  providerCapabilitiesService.declareRuntimeProviderCapabilities(FAKE_RUNTIME_CAPABILITIES);

  const declaration = providerCapabilitiesService.getRuntimeProviderCapabilities(FAKE_PROVIDER_ID);
  assert.ok(declaration, 'the fake declaration must be readable after it is installed');
  assert.deepEqual(declaration.lifecycleModes, ['per-run', 'resident']);
  assert.equal(declaration.defaultLifecycleMode, 'resident');
  assert.equal(declaration.multiplexedHost, false);
  assert.equal(declaration.residentFeatures?.inputWhileBusy, true);
  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes(FAKE_PROVIDER_ID), ['per-run', 'resident']);
  assert.equal(providerCapabilitiesService.resolveDefaultLifecycleMode(FAKE_PROVIDER_ID), 'resident');

  // The registry hands out detached copies: mutating a read-back array must not
  // change what the next reader sees (the reasoning `copyRuntimeCapabilities`
  // states).
  declaration.lifecycleModes.push('per-run');
  declaration.lifecycleModes.length = 0;
  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes(FAKE_PROVIDER_ID), ['per-run', 'resident']);

  // The production table is union-keyed and did not gain a row.
  assert.equal(
    providerCapabilitiesService.listAllProviderCapabilities().some((row) => row.provider === (FAKE_PROVIDER_ID as LLMProvider)),
    false,
    'the fake must not appear in the production capability table',
  );
});

test('(AC1) fake resident policy: opens the host, reports the badge/queue, and closes when its leases empty', async () => {
  providerCapabilitiesService.declareRuntimeProviderCapabilities(FAKE_RUNTIME_CAPABILITIES);
  const mode = providerCapabilitiesService.resolveDefaultLifecycleMode(FAKE_PROVIDER_ID);
  assert.equal(mode, 'resident', 'the mode the criterion drives comes from the fake declaration, not a literal');

  const manager = createFakeManager();
  const driver = createFakeHostDriver();
  const bound = await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-resident-1',
    driver,
    mode,
  });
  assert.equal(bound.ok, true, `bindSession refused: ${bound.ok ? '' : bound.code}`);

  // Open reading: a resident binding is opened holding `resident-policy` — the
  // mode's statement that the process sits between turns — so the badge is
  // `idle` and the queue already carries that one reason. Nothing was spawned.
  const opened = onlyHost(manager);
  assert.equal(opened.provider, FAKE_PROVIDER_ID);
  assert.equal(opened.mode, 'resident');
  assert.equal(opened.pid, null, 'the fake driver starts no process');
  assert.equal(opened.closeReason, null);
  assert.equal(driver.startHostCalls, 1);
  assert.equal(opened.state, 'idle', 'badge after the resident hold is opened');
  assert.deepEqual(leaseKinds(opened), ['resident-policy'], 'queue of held-work reasons');

  // Badge/queue readings come from the lease union the driver reports.
  assert.equal(manager.addLease('fixture-resident-1', { kind: 'turn', runId: 'fixture-turn-1' }), true);
  const busy = onlyHost(manager);
  assert.equal(busy.state, 'busy', 'badge while a turn is held');
  assert.deepEqual(leaseKinds(busy), ['resident-policy', 'turn'], 'queue of held-work reasons');
  assert.equal([...busy.bindings.values()][0].state, 'busy');

  // Dropping the turn leaves the resident hold, so the fake's
  // `closeWhenLeasesEmpty` must NOT fire yet.
  assert.equal(manager.removeLease('fixture-resident-1', 'turn'), true);
  assert.equal(onlyHost(manager).state, 'idle');
  assert.deepEqual(leaseKinds(onlyHost(manager)), ['resident-policy']);

  // Dropping the last reason empties the union; this fake policy closes.
  assert.equal(manager.removeLease('fixture-resident-1', 'resident-policy'), true);
  const closed = onlyHost(manager);
  assert.equal(closed.state, 'closed');
  assert.equal(closed.closeReason, 'released');
  assert.deepEqual(driver.closeReasons, ['released']);
  assert.equal([...closed.bindings.values()][0].detachReason, 'released');
});

test('(AC1) fake resident policy supersedes a live host on the next turn (the inverse of the shipped resident policy)', async () => {
  providerCapabilitiesService.declareRuntimeProviderCapabilities(FAKE_RUNTIME_CAPABILITIES);
  const manager = createFakeManager();
  const first = createFakeHostDriver();
  const second = createFakeHostDriver();

  const firstBound = await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-resident-2',
    driver: first,
    mode: 'resident',
  });
  assert.equal(firstBound.ok, true);
  // The resident binding is opened holding `resident-policy`; a background task
  // beside it makes the host `lingering`, which is the state `bindSession`
  // supersedes.
  manager.addLease('fixture-resident-2', { kind: 'background-task', id: 'fixture-bg-1' });
  assert.equal(onlyHost(manager).state, 'lingering');

  const secondBound = await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-resident-2',
    driver: second,
    mode: 'resident',
  });
  assert.equal(secondBound.ok, true);
  assert.deepEqual(first.closeReasons, ['superseded'], 'the fake resident policy superseded the previous host');
  assert.equal(second.startHostCalls, 1);

  const hosts = manager.snapshot();
  const closedHost = hosts.find((host) => host.closeReason === 'superseded');
  assert.ok(closedHost, 'the superseded host stays readable as a closed record');
  assert.equal(closedHost.state, 'closed');
  assert.equal(hosts.filter((host) => host.state !== 'closed').length, 1, 'exactly one live host remains');
});

test('(AC1) fake per-run policy neither supersedes nor closes on an empty lease set (the inverse of the shipped per-run policy)', async () => {
  providerCapabilitiesService.declareRuntimeProviderCapabilities(FAKE_RUNTIME_CAPABILITIES);
  const manager = createFakeManager();

  // Arm A — no supersede. `openHost` consults the policy directly; with
  // `supersedeOnNewTurn: false` the previous host is left alone and a second
  // one is opened. Production's per-run policy would have closed the first as
  // `superseded`.
  const first = createFakeHostDriver();
  const second = createFakeHostDriver();
  const firstBound = await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-per-run-1',
    driver: first,
    mode: 'per-run',
    scopeKey: 'fixture-scope-a',
  });
  if (!firstBound.ok) assert.fail(`bindSession refused: ${firstBound.code}`);
  assert.equal(manager.addLease('fixture-per-run-1', { kind: 'turn', runId: 'fixture-turn-2' }), true);
  assert.equal(manager.liveHostForSession('fixture-per-run-1')?.state, 'busy');

  await manager.openHost({
    provider: FAKE_PROVIDER,
    mode: 'per-run',
    appSessionId: 'fixture-per-run-1',
    driver: second,
    scopeKey: 'fixture-scope-a',
  });
  assert.deepEqual(first.closeReasons, [], 'the fake per-run policy does not supersede');
  assert.equal(manager.snapshot().filter((host) => host.state !== 'closed').length, 2);
  assert.ok(manager.snapshot().some((host) => host.hostId === firstBound.hostId && host.state === 'busy'));

  // Arm B — no close on an empty lease set. A separate session so the session
  // index still points at the host whose turn is released. With
  // `closeWhenLeasesEmpty: false` the host stays idle instead of closing as
  // `turn-complete`.
  const third = createFakeHostDriver();
  const thirdBound = await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-per-run-2',
    driver: third,
    mode: 'per-run',
    scopeKey: 'fixture-scope-b',
  });
  if (!thirdBound.ok) assert.fail(`bindSession refused: ${thirdBound.code}`);
  assert.equal(manager.addLease('fixture-per-run-2', { kind: 'turn', runId: 'fixture-turn-3' }), true);
  assert.equal(manager.liveHostForSession('fixture-per-run-2')?.state, 'busy');
  assert.equal(manager.removeLease('fixture-per-run-2', 'turn'), true);

  const released = manager.liveHostForSession('fixture-per-run-2');
  assert.ok(released, 'the fake per-run policy kept the host after its turn lease was released');
  assert.equal(released.hostId, thirdBound.hostId);
  assert.equal(released.state, 'idle');
  assert.equal(released.closeReason, null);
  assert.deepEqual(third.closeReasons, [], 'an empty lease set did not close the host under the fake policy');
});

test('(AC1) no real provider is spawned and no network is touched: the fake driver is the only process seam', async () => {
  providerCapabilitiesService.declareRuntimeProviderCapabilities(FAKE_RUNTIME_CAPABILITIES);
  const manager = createFakeManager();
  const driver = createFakeHostDriver();
  await manager.bindSession({
    provider: FAKE_PROVIDER,
    appSessionId: 'fixture-isolation-1',
    driver,
    mode: 'resident',
  });
  const host = onlyHost(manager);
  assert.equal(driver.startHostCalls, 1);
  assert.equal(host.pid, null);
  assert.equal(host.scopeKey, null);
  // The only module-level side effect the criterion installs is the fake
  // declaration; no provider package, runtime or CLI is imported for it.
  assert.equal(providerCapabilitiesService.getRuntimeProviderCapabilities(FAKE_PROVIDER_ID)?.provider, FAKE_PROVIDER_ID);
});

// ---------------------------
//----------------- SHELL POLICY (DATA, NO PROVIDER BRANCH) ------------
test('(AC2) the fake Shell policy is a descriptor-data variant, and the production view reads that field without naming a provider', () => {
  // The fake rows are two values of the ONE policy object the workspace consumes.
  assert.equal(shellClosedFor(FAKE_RESIDENT_UI_ROW, 'resident'), true, 'a resident fake row closes the Shell');
  assert.equal(noticeShownFor(FAKE_RESIDENT_UI_ROW, 'resident'), true, 'a closed Shell draws the resident notice');
  assert.equal(shellClosedFor(FAKE_RESIDENT_UI_ROW, 'per-run'), false, 'a per-run fake session keeps the Shell');
  assert.equal(noticeShownFor(FAKE_RESIDENT_UI_ROW, 'per-run'), false, 'an open Shell draws no notice');
  assert.equal(shellClosedFor(FAKE_PER_RUN_UI_ROW, 'resident'), false, 'the field decides, not the id');
  assert.equal(noticeShownFor(FAKE_PER_RUN_UI_ROW, 'resident'), false, 'the field decides, not the id');
  assert.equal(shellClosedFor(undefined, 'resident'), false, 'an unknown provider closes nothing');
  assert.equal(noticeShownFor(undefined, 'resident'), false, 'an unknown provider draws no notice');

  // Parity with the production view, read from source so the server criterion
  // needs no `src/` import (the server tsconfig excludes `../src`).
  const viewSource = readFileSync(
    path.join(REPO_ROOT, 'src/modules/project-workspace/WorkspaceMain.tsx'),
    'utf8',
  );
  assert.match(
    viewSource,
    /resolveProviderDescriptor\(reading\.provider\)\?\.residentUiPolicy \?\? OPEN_RESIDENT_UI_POLICY/,
    'the view must read the descriptor policy, which is the seam the fake row substitutes into',
  );
  assert.match(
    viewSource,
    /residentUiPolicy\.shell === 'closed'/,
    'the Shell tab decision must come from the policy data',
  );
  assert.match(
    viewSource,
    /residentUiPolicy\.notice === 'shown'/,
    'the badge/notice decision must come from the policy data',
  );
  assert.doesNotMatch(
    viewSource,
    /reading\.provider\s*[!=]==\s*['"]/,
    'the Shell decision must not branch on a provider id',
  );

  // And the policy is declared on the descriptor shape, once.
  const constantsSource = readFileSync(path.join(REPO_ROOT, 'src/shared/constants.ts'), 'utf8');
  assert.match(constantsSource, /residentUiPolicy: ResidentUiPolicy;/, 'the policy field is typed descriptor data');
  assert.match(constantsSource, /shell: 'closed' \| 'open';/, 'the Shell decision is a typed union');
  assert.match(constantsSource, /notice: 'shown' \| 'hidden';/, 'the badge/notice decision is a typed union');
});

// ---------------------------
//----------------- ISOLATION: FRESH PROCESS ------------
test('(AC5) a fresh non-test process does not list the fake provider', () => {
  const probe = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import('./server/modules/providers/services/provider-capabilities.service.ts').then((m) => { console.log('PROVIDERS=' + m.providerCapabilitiesService.listAllProviderCapabilities().map((row) => row.provider).join(',')); process.exit(0); }).catch((error) => { console.error(error); process.exit(1); });",
    ],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env, TSX_TSCONFIG_PATH: 'server/tsconfig.json' },
    },
  );
  assert.equal(probe.status, 0, `fresh-process probe failed: ${probe.stderr}`);
  const line = probe.stdout.split('\n').find((entry) => entry.startsWith('PROVIDERS='));
  assert.ok(line, `probe printed no PROVIDERS line: ${probe.stdout}`);
  const ids = line.slice('PROVIDERS='.length).split(',');
  assert.ok(ids.includes('claude'), 'the production table is readable in the fresh process');
  assert.equal(ids.includes(FAKE_PROVIDER_ID), false, 'the fake is absent unless the criterion declares it');
});
