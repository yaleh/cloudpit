/**
 * AC-512 — the typed provider descriptor is the single source of execution
 * composition, and host lifecycle dependencies are supplied at the composition
 * root instead of being captured as hidden process-wide state.
 *
 * THE DESCRIPTOR. `providerRegistry.resolveProviderDescriptor(id)` pairs one
 * provider implementation with the capability row it was registered under and
 * the resident turn entry its mounted driver serves. This criterion drives the
 * REAL registry (no fake table), so a provider whose declaration and mounted
 * facets disagree reds here rather than in whichever dispatch call site happens
 * to recombine them next. Both directions are covered: a provider that declares
 * `resident` must mount a runnable driver, and a provider that mounts none must
 * not be described as serving resident execution.
 *
 * THE COMPOSITION ROOT. The Codex resident driver used to import the
 * process-wide session-host manager while `provider.registry.ts` evaluated. The
 * dependency is now a constructor input installed by `session-hosts-wiring.ts`.
 * The reading is both structural (the shipped files no longer contain the
 * import, and the wiring installs the manager) and behavioural (a manager
 * installed here is the one the driver's on-demand start really reaches; a
 * provider constructed with no manager fails closed).
 *
 * THE DEBUG COMPOSITION. The debug agent is a runtime-registered id outside
 * `LLMProvider`, so its lifecycle facts come from
 * `declareRuntimeProviderCapabilities` rather than the union table. A child
 * process (the gate is process-wide and cached on first read) opens it and
 * reads the descriptor the production registry composes, so "the non-union
 * composition produces a descriptor too" is measured, not assumed.
 *
 * MODULE-EVALUATION NEUTRALITY. This file is itself the goal criterion's
 * command (`npx tsx --test <this file>` from the repository root), so it must
 * not resolve a VALUE import through the `@/` alias while it evaluates: the
 * root tsconfig maps that alias to `src/*`, and the criterion would die with
 * ERR_MODULE_NOT_FOUND before a single test registered. Everything above the
 * `PROBE_VAR` branch is a Node built-in import or a type-only alias (erased by
 * the TS transform); the production modules are reached only inside the child
 * probe, which is spawned with `server/tsconfig.json`. The parent parses that
 * child's JSON reading and asserts; the source-shape assertions still read the
 * shipped files directly.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Type-only aliases: the TS transform erases them, so no alias is resolved at
// module evaluation. The child probe sees the same types through the same alias
// with `server/tsconfig.json`, where they really point at the server tree.
type HostResidentLaunch = import('@/shared/types.js').HostResidentLaunch;
type ProcessHost = import('@/shared/types.js').ProcessHost;
type CodexResidentHostPort = import('@/modules/providers/index.js').CodexResidentHostPort;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const THIS_FILE = fileURLToPath(import.meta.url);
const TSX_CLI = path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');
const CODEX_PROVIDER = path.join(HERE, '../list/codex/codex.provider.ts');
const SESSION_HOSTS_WIRING = path.join(REPO_ROOT, 'server/session-hosts-wiring.ts');

const PROBE_VAR = 'PROVIDER_DESCRIPTOR_PROBE';
const PROBE_MARKER = '__PROVIDER_DESCRIPTOR_READING__';

/** One registered provider's composed descriptor, reduced to readable facts. */
type ProbeProviderReading = {
  id: string;
  hasDescriptor: boolean;
  /** `descriptor.provider === provider` — the registered instance, not a copy. */
  descriptorNamesRegisteredInstance: boolean;
  /** `descriptor.capabilities !== undefined`. */
  hasCapabilities: boolean;
  /** `descriptor.capabilities === providerCapabilitiesService.getProviderCapabilities(id)`. */
  capabilitiesCarriesLiveRow: boolean;
  /** The modes the descriptor publishes, copied. */
  lifecycleModes: string[];
  /** The union row's or the runtime declaration's modes, copied. */
  declaredModes: string[];
  /** `typeof provider.hostDriver?.run === 'function'`. */
  mountsRunnableDriver: boolean;
  /** `provider.hostDriver !== undefined`. */
  mountsHostDriver: boolean;
  /** `descriptor.residentEntry !== null`. */
  hasResidentEntry: boolean;
  /** `descriptor.residentEntry === null`. */
  residentEntryIsNull: boolean;
};

type ProbeReading = {
  providers: ProbeProviderReading[];
  providerCount: number;
  descriptorCount: number;
  unknownResolvesUndefined: boolean;
  /** The installed manager's behavioural reading for the Codex driver. */
  injectedLaunch: { hostId: string; openedCount: number };
  /** A provider constructed with a null manager, asked to start a resident host. */
  failClosed: { rejected: boolean; message: string | null };
};

/**
 * The child-process probe: the only place production modules are evaluated.
 *
 * Installs the composition input BEFORE any descriptor is read (the Codex
 * driver is built on first use, so this is the manager its construction
 * receives), then takes every behavioural reading — descriptor pairing,
 * capability agreement, the driverless providers, the injected launch, the
 * fail-closed construction — and prints one JSON marker line.
 */
async function runProbe(): Promise<void> {
  const { CodexProvider } = await import('@/modules/providers/list/codex/codex.provider.js');
  const {
    installProviderHostComposition,
    providerCapabilitiesService,
    providerRegistry,
  } = await import('@/modules/providers/index.js');

  const opened: unknown[] = [];
  const installedManager = {
    snapshot: (): ProcessHost[] => [],
    openHost: async (input: unknown): Promise<ProcessHost> => {
      opened.push(input);
      return { hostId: 'injected-host', pid: 4242 } as ProcessHost;
    },
  } satisfies CodexResidentHostPort;

  installProviderHostComposition({ sessionHostManager: installedManager });

  const providers = providerRegistry.listProviders();
  const descriptors = providerRegistry.listProviderDescriptors();

  const readings: ProbeProviderReading[] = providers.map((provider) => {
    const descriptor = providerRegistry.resolveProviderDescriptor(provider.id);
    const driver = provider.hostDriver as { run?: unknown } | undefined;
    // The union row is the one the capability service publishes; a runtime id
    // (the debug agent) has no row and states its facts through the declaration.
    const declaredModes = descriptor?.capabilities?.lifecycleModes
      ?? providerCapabilitiesService.getRuntimeProviderCapabilities(provider.id)?.lifecycleModes
      ?? [];

    return {
      id: provider.id,
      hasDescriptor: descriptor !== undefined,
      descriptorNamesRegisteredInstance: descriptor?.provider === provider,
      hasCapabilities: descriptor?.capabilities !== undefined,
      capabilitiesCarriesLiveRow:
        descriptor?.capabilities === providerCapabilitiesService.getProviderCapabilities(provider.id),
      lifecycleModes: descriptor === undefined ? [] : [...descriptor.lifecycleModes],
      declaredModes: [...declaredModes],
      mountsRunnableDriver: typeof driver?.run === 'function',
      mountsHostDriver: provider.hostDriver !== undefined,
      hasResidentEntry: descriptor !== undefined && descriptor.residentEntry !== null,
      residentEntryIsNull: descriptor !== undefined && descriptor.residentEntry === null,
    };
  });

  // Behavioural: the installed manager is the one the driver's on-demand start
  // really reaches — nothing on this path names a module-scope singleton.
  const driver = providerRegistry.resolveProvider('codex').hostDriver as unknown as {
    startResidentSession(
      appSessionId: string,
      input: HostResidentLaunch,
    ): Promise<{ hostId: string; pid: number }>;
  };
  const launched = await driver.startResidentSession('session-injected', {
    options: {},
    context: { resolveProviderSessionId: () => 'thread-injected' },
  } as unknown as HostResidentLaunch);

  // A provider built with no manager fails closed with the readable refusal.
  const unwired = new CodexProvider({ resolveHostManager: () => null });
  const unwiredDriver = unwired.hostDriver as unknown as {
    startResidentSession(appSessionId: string, input: HostResidentLaunch): Promise<unknown>;
  };
  let failClosed: ProbeReading['failClosed'];
  try {
    await unwiredDriver.startResidentSession('session-unwired', {
      options: {},
      context: { resolveProviderSessionId: () => 'thread-unwired' },
    } as unknown as HostResidentLaunch);
    failClosed = { rejected: false, message: null };
  } catch (error) {
    failClosed = {
      rejected: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  const reading: ProbeReading = {
    providers: readings,
    providerCount: providers.length,
    descriptorCount: descriptors.length,
    unknownResolvesUndefined: providerRegistry.resolveProviderDescriptor('__unknown__') === undefined,
    injectedLaunch: { hostId: launched.hostId, openedCount: opened.length },
    failClosed,
  };
  console.log(`${PROBE_MARKER}${JSON.stringify(reading)}`);
}

/**
 * Runs the probe in a child process under `server/tsconfig.json` and returns
 * its parsed reading.
 *
 * Two processes are cached separately: the closed-gate reading measures the
 * union registration set (the debug id is not registered), and the open-gate
 * reading measures the runtime composition. Both start with the gate decided,
 * because the debug gate is evaluated once per process and cached.
 */
const probeCache = new Map<'normal' | 'debug', ProbeReading>();
function readProbe(mode: 'normal' | 'debug'): ProbeReading {
  const cached = probeCache.get(mode);
  if (cached) {
    return cached;
  }

  const stdout = execFileSync(
    process.execPath,
    [TSX_CLI, '--tsconfig', 'server/tsconfig.json', THIS_FILE],
    {
      cwd: REPO_ROOT,
      env: mode === 'debug'
        ? {
            ...process.env,
            DEBUG_AGENT: '1',
            DEBUG_AGENT_HOME: path.join(os.tmpdir(), `provider-descriptor-debug-${process.pid}`),
            [PROBE_VAR]: '1',
          }
        : {
            ...process.env,
            // Closed explicitly: an ambient open gate would change the measured
            // population for the union readings below.
            DEBUG_AGENT: '0',
            [PROBE_VAR]: '1',
          },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    },
  );

  const line = stdout.split('\n').find((entry) => entry.startsWith(PROBE_MARKER));
  assert.ok(line, `the probe printed no reading; stdout was:\n${stdout}`);
  const reading = JSON.parse(line.slice(PROBE_MARKER.length)) as ProbeReading;
  probeCache.set(mode, reading);
  return reading;
}

if (process.env[PROBE_VAR] === '1') {
  await runProbe();
} else {
  test('every registered provider has a descriptor paired with its implementation', () => {
    const reading = readProbe('normal');

    assert.equal(reading.descriptorCount, reading.providerCount);
    for (const provider of reading.providers) {
      assert.ok(provider.hasDescriptor, `${provider.id} must have a descriptor`);
      assert.equal(
        provider.descriptorNamesRegisteredInstance,
        true,
        `${provider.id}: the descriptor names the registered instance`,
      );
    }
    assert.equal(reading.unknownResolvesUndefined, true);
  });

  test('declared capabilities agree with the mounted facets for every provider', () => {
    const reading = readProbe('normal');

    for (const provider of reading.providers) {
      assert.ok(provider.hasDescriptor);
      assert.equal(
        provider.capabilitiesCarriesLiveRow,
        true,
        `${provider.id}: the descriptor carries the live capability row`,
      );
      assert.deepEqual(
        provider.lifecycleModes,
        provider.declaredModes,
        `${provider.id}: lifecycle modes come from the union row or the runtime declaration`,
      );

      if (provider.declaredModes.includes('resident')) {
        assert.equal(
          provider.mountsRunnableDriver,
          true,
          `${provider.id} declares resident, so it must mount a runnable driver`,
        );
        assert.equal(
          provider.hasResidentEntry,
          true,
          `${provider.id}: a declared resident mode produces a resident entry`,
        );
      } else {
        assert.equal(
          provider.residentEntryIsNull,
          true,
          `${provider.id}: no resident declaration, no resident entry`,
        );
      }
    }
  });

  test('a provider that mounts no host driver is described as per-run only', () => {
    const reading = readProbe('normal');

    for (const id of ['cursor', 'opencode'] as const) {
      const provider = reading.providers.find((entry) => entry.id === id);
      assert.ok(provider, `${id} must be a registered provider`);
      assert.ok(provider.hasDescriptor, `${id} must resolve a descriptor`);
      assert.equal(provider.mountsHostDriver, false, `${id} must really mount no host driver`);
      assert.deepEqual(provider.lifecycleModes, ['per-run']);
      assert.equal(provider.residentEntryIsNull, true, `${id}: no driver, no resident execution`);
    }
  });

  test('the debug composition (a runtime-registered id) produces a resident descriptor', () => {
    const reading = readProbe('debug');

    const debug = reading.providers.find((entry) => entry.id === 'debug');
    assert.ok(debug, 'an open gate registers the debug provider under its runtime id');
    assert.deepEqual(debug.lifecycleModes, ['per-run', 'resident']);
    assert.equal(debug.hasCapabilities, false, 'the debug id is outside the union, so it has no union row');
    assert.equal(debug.hasResidentEntry, true, 'a runtime-registered resident id resolves a resident entry');
    assert.equal(reading.providers.some((entry) => entry.id === '__unknown__'), false);
  });

  test('the host manager is a composition input, not an import-time capture', () => {
    const codexSource = readFileSync(CODEX_PROVIDER, 'utf8');
    assert.equal(
      /from '@\/modules\/session-hosts\//.test(codexSource),
      false,
      'the Codex provider must not import the process-wide session-host manager',
    );
    assert.match(codexSource, /resolveHostManager/, 'the driver takes the manager from its composition input');

    const wiringSource = readFileSync(SESSION_HOSTS_WIRING, 'utf8');
    assert.match(
      wiringSource,
      /installProviderHostComposition\(\{\s*sessionHostManager\s*\}\)/,
      'the composition root installs the process-wide manager explicitly',
    );

    // Behavioural: the installed manager is the one the driver's on-demand start
    // really reaches — nothing on this path names a module-scope singleton.
    const reading = readProbe('normal');
    assert.equal(reading.injectedLaunch.hostId, 'injected-host');
    assert.equal(reading.injectedLaunch.openedCount, 1, 'the injected manager opened the host');
  });

  test('a provider constructed without a manager fails closed instead of reaching a hidden singleton', () => {
    const reading = readProbe('normal');

    assert.equal(reading.failClosed.rejected, true, 'the unwired driver must reject');
    assert.match(
      reading.failClosed.message ?? '',
      /needs the session-host manager/,
    );
  });
}
