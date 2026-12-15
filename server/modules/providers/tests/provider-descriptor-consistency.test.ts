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
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { CodexProvider } from '@/modules/providers/list/codex/codex.provider.js';
import {
  installProviderHostComposition,
  providerCapabilitiesService,
  providerRegistry,
  type CodexResidentHostPort,
} from '@/modules/providers/index.js';
import type { HostResidentLaunch, ProcessHost } from '@/shared/types.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const CODEX_PROVIDER = path.join(HERE, '../list/codex/codex.provider.ts');
const SESSION_HOSTS_WIRING = path.join(REPO_ROOT, 'server/session-hosts-wiring.ts');

const PROBE_VAR = 'PROVIDER_DESCRIPTOR_PROBE';
const PROBE_MARKER = '__PROVIDER_DESCRIPTOR_READING__';

/** The manager every descriptor reading below is composed over. */
const opened: unknown[] = [];
const installedManager = {
  snapshot: (): ProcessHost[] => [],
  openHost: async (input: unknown): Promise<ProcessHost> => {
    opened.push(input);
    return { hostId: 'injected-host', pid: 4242 } as ProcessHost;
  },
} satisfies CodexResidentHostPort;

// Installed BEFORE any descriptor is read: the Codex driver is built on first
// use, so this is the manager its construction receives.
installProviderHostComposition({ sessionHostManager: installedManager });

if (process.env[PROBE_VAR] === '1') {
  // Child-process probe: the debug gate is evaluated once per process, so the
  // open gate can only be observed from a process that started with it set.
  const reading = providerRegistry.listProviderDescriptors().map((descriptor) => ({
    id: descriptor.provider.id,
    lifecycleModes: descriptor.lifecycleModes,
    hasCapabilities: descriptor.capabilities !== undefined,
    hasResidentEntry: descriptor.residentEntry !== null,
  }));
  console.log(`${PROBE_MARKER}${JSON.stringify(reading)}`);
} else {
  test('every registered provider has a descriptor paired with its implementation', () => {
    const providers = providerRegistry.listProviders();
    const descriptors = providerRegistry.listProviderDescriptors();

    assert.equal(descriptors.length, providers.length);
    for (const provider of providers) {
      const descriptor = providerRegistry.resolveProviderDescriptor(provider.id);
      assert.ok(descriptor, `${provider.id} must have a descriptor`);
      assert.equal(descriptor.provider, provider, `${provider.id}: the descriptor names the registered instance`);
    }
    assert.equal(providerRegistry.resolveProviderDescriptor('__unknown__'), undefined);
  });

  test('declared capabilities agree with the mounted facets for every provider', () => {
    for (const provider of providerRegistry.listProviders()) {
      const descriptor = providerRegistry.resolveProviderDescriptor(provider.id);
      assert.ok(descriptor);
      const driver = provider.hostDriver as { run?: unknown } | undefined;
      const declaredModes = descriptor.capabilities?.lifecycleModes
        ?? providerCapabilitiesService.getRuntimeProviderCapabilities(provider.id)?.lifecycleModes
        ?? [];

      // The union row is the one the capability service publishes; a runtime id
      // (the debug agent) has no row and states its facts through the declaration.
      assert.equal(
        descriptor.capabilities,
        providerCapabilitiesService.getProviderCapabilities(provider.id),
        `${provider.id}: the descriptor carries the live capability row`,
      );
      assert.deepEqual(
        [...descriptor.lifecycleModes],
        [...declaredModes],
        `${provider.id}: lifecycle modes come from the union row or the runtime declaration`,
      );

      if (declaredModes.includes('resident')) {
        assert.equal(typeof driver?.run, 'function', `${provider.id} declares resident, so it must mount a runnable driver`);
        assert.ok(descriptor.residentEntry, `${provider.id}: a declared resident mode produces a resident entry`);
      } else {
        assert.equal(descriptor.residentEntry, null, `${provider.id}: no resident declaration, no resident entry`);
      }
    }
  });

  test('a provider that mounts no host driver is described as per-run only', () => {
    for (const id of ['cursor', 'opencode'] as const) {
      const provider = providerRegistry.resolveProvider(id);
      const descriptor = providerRegistry.resolveProviderDescriptor(id);
      assert.ok(descriptor);
      assert.equal(provider.hostDriver, undefined, `${id} must really mount no host driver`);
      assert.deepEqual(descriptor.lifecycleModes, ['per-run']);
      assert.equal(descriptor.residentEntry, null, `${id}: no driver, no resident execution`);
    }
  });

  test('the debug composition (a runtime-registered id) produces a resident descriptor', () => {
    const stdout = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs'),
        '--tsconfig',
        'server/tsconfig.json',
        fileURLToPath(import.meta.url),
      ],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          DEBUG_AGENT: '1',
          DEBUG_AGENT_HOME: path.join(os.tmpdir(), `provider-descriptor-debug-${process.pid}`),
          [PROBE_VAR]: '1',
        },
        encoding: 'utf8',
      },
    );
    const line = stdout.split('\n').find((entry) => entry.startsWith(PROBE_MARKER));
    assert.ok(line, `the probe printed no reading; stdout was:\n${stdout}`);
    const reading = JSON.parse(line.slice(PROBE_MARKER.length)) as Array<{
      id: string;
      lifecycleModes: string[];
      hasCapabilities: boolean;
      hasResidentEntry: boolean;
    }>;

    const debug = reading.find((entry) => entry.id === 'debug');
    assert.ok(debug, 'an open gate registers the debug provider under its runtime id');
    assert.deepEqual(debug.lifecycleModes, ['per-run', 'resident']);
    assert.equal(debug.hasCapabilities, false, 'the debug id is outside the union, so it has no union row');
    assert.equal(debug.hasResidentEntry, true, 'a runtime-registered resident id resolves a resident entry');
    assert.equal(reading.some((entry) => entry.id === '__unknown__'), false);
  });

  test('the host manager is a composition input, not an import-time capture', async () => {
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
    const driver = providerRegistry.resolveProvider('codex').hostDriver as unknown as {
      startResidentSession(
        appSessionId: string,
        input: HostResidentLaunch,
      ): Promise<{ hostId: string; pid: number }>;
    };
    const result = await driver.startResidentSession('session-injected', {
      options: {},
      context: { resolveProviderSessionId: () => 'thread-injected' },
    } as unknown as HostResidentLaunch);

    assert.equal(result.hostId, 'injected-host');
    assert.equal(opened.length, 1, 'the injected manager opened the host');
  });

  test('a provider constructed without a manager fails closed instead of reaching a hidden singleton', async () => {
    const provider = new CodexProvider({ resolveHostManager: () => null });
    const driver = provider.hostDriver as unknown as {
      startResidentSession(
        appSessionId: string,
        input: HostResidentLaunch,
      ): Promise<{ hostId: string; pid: number }>;
    };
    await assert.rejects(
      () => driver.startResidentSession('session-unwired', {
        options: {},
        context: { resolveProviderSessionId: () => 'thread-unwired' },
      } as unknown as HostResidentLaunch),
      /needs the session-host manager/,
    );
  });
}
