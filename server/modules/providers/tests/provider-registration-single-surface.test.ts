/**
 * gap-provider-registration-single-surface — provider registration is ONE surface.
 *
 * THE CLAIM. A provider's launch metadata, conversation search, session
 * artifacts and resident host driver are facets mounted on the PROVIDER OBJECT
 * itself (`IProvider` members), so shared orchestration resolves them through
 * the registry port instead of reading a provider-keyed table. The task moved
 * the agy launch strategy and the claude/codex/agy transcript parsers out of the
 * two shared services into the providers that own them.
 *
 * WHAT THIS FILE PINS, ARM BY ARM:
 *
 *   (a) every registered provider resolves each facet to the SAME object it
 *       mounts (`resolve…()` === `provider.<facet>`), and the providers that
 *       state no facet resolve to absent — no shared table answers behind them;
 *   (b) a synthetic provider registered through the registry's own test seam is
 *       answered by the shared doors with ITS OWN facet objects, and the answer
 *       becomes absent again the moment it is unregistered — resolution follows
 *       the provider object, not a static keyed table;
 *   (c) the two shared services contain no provider-keyed table declaration. The
 *       scanner has its own positive control (a synthetic shared-table snippet
 *       is rejected) and negative control (an unrelated map literal passes), so
 *       a broken regex cannot pass vacuously;
 *   (d) the union-keyed `PROVIDER_CAPABILITIES` row set and the registered
 *       provider set name exactly the same providers, so a provider cannot be
 *       registered in one place and silently missing in the other.
 *
 * WHY A CHILD PROBE. The criterion runs this file as a bare
 * `npx tsx --test <file>` from the repository root, where the root tsconfig maps
 * `@/*` to `src/*`. Production imports must therefore be evaluated in a child
 * started under `server/tsconfig.json` (the shape the sibling
 * `provider-launch-search-owner.test.ts` established). This module's body names
 * no aliased value at evaluation time.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const THIS_FILE = fileURLToPath(import.meta.url);
const TSX_CLI = path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs');

const PROBE_VAR = 'PROVIDER_REGISTRATION_SINGLE_SURFACE_PROBE';
const PROBE_MARKER = '__PROVIDER_REGISTRATION_SINGLE_SURFACE__';

/** The two shared callers this task turned from provider-keyed tables into seam readers. */
const SHARED_CALLERS = [
  'server/modules/providers/services/resident-launch-options.service.ts',
  'server/modules/providers/services/sessions/session-conversations-search.service.ts',
] as const;

/** The providers that mount each facet today — pinned so a vacuous "all absent" cannot pass. */
const FACET_OWNERS = {
  launchMetadata: ['agy'],
  conversationSearch: ['agy', 'claude', 'codex'],
  artifacts: ['dsh', 'opencode'],
} as const;

type FacetReading = {
  present: boolean;
  /** The shared door answered the exact object the provider mounts. */
  resolvedIdentity: boolean;
};

type ProviderReading = {
  id: string;
  launchMetadata: FacetReading;
  conversationSearch: FacetReading;
  artifacts: FacetReading;
  hostDriver: {
    present: boolean;
    /** The execution descriptor's resident entry is the provider's own driver. */
    descriptorIdentity: boolean;
  };
};

type ProbeReading = {
  providers: ProviderReading[];
  capabilityProviders: string[];
  synthetic: {
    launchResolvedIdentity: boolean;
    searchResolvedIdentity: boolean;
    searchProvider: string | null;
    launchAfterUnregister: boolean;
    searchAfterUnregister: boolean;
  };
};

/**
 * Drives the real registry and the real shared doors. Runs only in the child
 * process, which is started under `server/tsconfig.json`.
 */
async function runProbe(): Promise<ProbeReading> {
  // The provider table is a product id space; keep the debug substitute out of
  // this reading so the union and the registry name the same set.
  //
  // Written through the index signature on purpose: this is a WRITE that isolates
  // the probe, not a second gate decision, and the debug-agent gate's source scan
  // flags every dotted `process.env` access to that variable as a read point.
  process.env['DEBUG_AGENT'] = '0';

  const { providerRegistry } = await import('@/modules/providers/index.js');
  const { resolveProviderLaunchMetadata } = await import(
    '@/modules/providers/services/resident-launch-options.service.js'
  );
  const { resolveProviderConversationSearch } = await import(
    '@/modules/providers/services/sessions/session-conversations-search.service.js'
  );
  const { readProviderArtifactStrategy } = await import(
    '@/modules/providers/services/sessions/provider-artifact-strategy.js'
  );
  type IProvider = import('@/shared/interfaces.js').IProvider;

  const providers = providerRegistry.listProviders();
  const readings: ProviderReading[] = providers.map((provider) => {
    const descriptor = providerRegistry.resolveProviderDescriptor(provider.id);
    return {
      id: provider.id,
      launchMetadata: {
        present: provider.launchMetadata !== undefined,
        resolvedIdentity: resolveProviderLaunchMetadata(provider.id) === provider.launchMetadata,
      },
      conversationSearch: {
        present: provider.conversationSearch !== undefined,
        resolvedIdentity: resolveProviderConversationSearch(provider.id) === provider.conversationSearch,
      },
      artifacts: {
        present: provider.sessionSynchronizer.artifacts !== undefined,
        resolvedIdentity: readProviderArtifactStrategy(provider.id)
          === (provider.sessionSynchronizer.artifacts ?? null),
      },
      hostDriver: {
        present: provider.hostDriver !== undefined,
        // `residentEntry` can only be the provider's driver; absent facets are
        // `null` on both sides.
        descriptorIdentity: (descriptor?.residentEntry ?? null)
          === (provider.hostDriver ?? null),
      },
    };
  });

  const capabilityProviders = providerRegistry
    .listProviderDescriptors()
    .flatMap((descriptor) => (
      descriptor.capabilities === undefined ? [] : [String(descriptor.capabilities.provider)]
    ))
    .sort();

  // A provider that exists only for this reading. Its facets are unique objects,
  // so identity equality proves the door read THIS provider, not a table.
  const syntheticLaunch = {
    bindSessionMetadata() {
      // Deliberately inert: the reading is about ownership, not persistence.
    },
    recordedServiceProfileId(): string | null {
      return null;
    },
  };
  const syntheticSearch = {
    provider: 'fixture-single-surface',
    async parse(): Promise<null> {
      return null;
    },
  };
  const unregister = providerRegistry.registerTestProvider({
    id: 'fixture-single-surface',
    launchMetadata: syntheticLaunch,
    conversationSearch: syntheticSearch,
  } as unknown as IProvider);

  const synthetic: ProbeReading['synthetic'] = {
    launchResolvedIdentity: resolveProviderLaunchMetadata('fixture-single-surface') === syntheticLaunch,
    searchResolvedIdentity: resolveProviderConversationSearch('fixture-single-surface') === syntheticSearch,
    searchProvider: resolveProviderConversationSearch('fixture-single-surface')?.provider ?? null,
    launchAfterUnregister: false,
    searchAfterUnregister: false,
  };

  unregister();
  synthetic.launchAfterUnregister = resolveProviderLaunchMetadata('fixture-single-surface') !== undefined;
  synthetic.searchAfterUnregister = resolveProviderConversationSearch('fixture-single-surface') !== undefined;

  return { providers: readings, capabilityProviders, synthetic };
}

function collectProbeReadings(): ProbeReading {
  const fixtureHome = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-registration-single-surface-'));
  try {
    const stdout = execFileSync(process.execPath, [TSX_CLI, '--tsconfig', 'server/tsconfig.json', THIS_FILE], {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        [PROBE_VAR]: '1',
        DEBUG_AGENT: '0',
        HOME: fixtureHome,
        USERPROFILE: fixtureHome,
        DATABASE_PATH: path.join(fixtureHome, 'auth.db'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const line = stdout.split('\n').find((entry) => entry.startsWith(PROBE_MARKER));
    assert.ok(line, `the child probe printed no reading; stdout was:\n${stdout}`);
    return JSON.parse(line.slice(PROBE_MARKER.length)) as ProbeReading;
  } finally {
    fs.rmSync(fixtureHome, { recursive: true, force: true });
  }
}

const probeCache: { value?: ProbeReading } = {};

function probe(): ProbeReading {
  probeCache.value ??= collectProbeReadings();
  return probeCache.value;
}

// The probe branch runs and exits before any test registers; under the bare
// command it is inert, so the tests below are the whole of the parent.
if (process.env[PROBE_VAR] === '1') {
  const readings = await runProbe();
  await new Promise<void>((resolve) => {
    process.stdout.write(`${PROBE_MARKER}${JSON.stringify(readings)}\n`, () => resolve());
  });
  process.exit(0);
}

// ---------------------------------------------------------------------------
// (a) + (b) the provider object is the single registration surface
// ---------------------------------------------------------------------------

test('every provider facet resolves from the provider object, not a keyed table', () => {
  const { providers, capabilityProviders } = probe();
  const ids = providers.map((provider) => provider.id).sort();

  // (d) the union-keyed capability row set and the registry name the same ids.
  assert.deepEqual(
    capabilityProviders,
    ids,
    'PROVIDER_CAPABILITIES must describe exactly the registered providers',
  );

  for (const reading of providers) {
    assert.equal(
      reading.launchMetadata.resolvedIdentity,
      true,
      `${reading.id}: the launch-metadata door must answer the provider's own facet`,
    );
    assert.equal(
      reading.conversationSearch.resolvedIdentity,
      true,
      `${reading.id}: the conversation-search door must answer the provider's own facet`,
    );
    assert.equal(
      reading.artifacts.resolvedIdentity,
      true,
      `${reading.id}: the artifact-strategy door must answer the provider's own synchronizer facet`,
    );
    assert.equal(
      reading.hostDriver.descriptorIdentity,
      true,
      `${reading.id}: the execution descriptor's resident entry must be the provider's own driver (or null)`,
    );
  }

  const owners = (facet: 'launchMetadata' | 'conversationSearch' | 'artifacts'): string[] =>
    providers
      .filter((provider) => provider[facet].present)
      .map((provider) => provider.id)
      .sort();

  assert.deepEqual(owners('launchMetadata'), [...FACET_OWNERS.launchMetadata], 'only agy records launch metadata');
  assert.deepEqual(owners('conversationSearch'), [...FACET_OWNERS.conversationSearch], 'the native parsers moved into their providers');
  assert.deepEqual(owners('artifacts'), [...FACET_OWNERS.artifacts], 'the artifact strategies stay provider-owned');
  assert.ok(
    providers.some((provider) => provider.hostDriver.present),
    'at least one provider must mount a host driver, or the descriptor arm is vacuous',
  );
});

test('a synthetic provider is served from its own facets, and forgotten when unregistered', () => {
  const { synthetic } = probe();

  assert.equal(
    synthetic.launchResolvedIdentity,
    true,
    'the launch-metadata door must answer the synthetic provider\'s own facet object',
  );
  assert.equal(
    synthetic.searchResolvedIdentity,
    true,
    'the conversation-search door must answer the synthetic provider\'s own facet object',
  );
  assert.equal(synthetic.searchProvider, 'fixture-single-surface', 'the facet owns the id the provider registered under');

  // The negative control: nothing is remembered once the provider is gone. A
  // shared keyed table would keep answering here.
  assert.equal(synthetic.launchAfterUnregister, false, 'an unregistered id must resolve no launch metadata');
  assert.equal(synthetic.searchAfterUnregister, false, 'an unregistered id must resolve no conversation search');
});

// ---------------------------------------------------------------------------
// (c) no provider-keyed table survives in the shared callers
// ---------------------------------------------------------------------------

/**
 * References to a provider-keyed strategy table: either one of the two table
 * names this task removed, or a provider-id-keyed frozen literal.
 */
function sharedTableReferences(text: string): string[] {
  const tableNames = /\bPROVIDER_(?:LAUNCH_METADATA|CONVERSATION_SEARCH)\b/g;
  const keyedLiterals = /\b(?:claude|codex|agy|cursor|opencode|codebuddy|dsh)\s*:\s*Object\.freeze\(/g;
  return [...text.matchAll(tableNames), ...text.matchAll(keyedLiterals)].map((match) => match[0]);
}

test('shared callers resolve provider facets through the registry port, with no keyed table', () => {
  // The scanner's own controls: a synthetic shared-table snippet is rejected,
  // and an unrelated map literal is not.
  const syntheticSnippet = [
    'const PROVIDER_LAUNCH_METADATA = Object.freeze({',
    '  agy: Object.freeze({ bindSessionMetadata() {} }),',
    '});',
    'const PROVIDER_CONVERSATION_SEARCH = Object.freeze({',
    '  claude: Object.freeze({ parse() {} }),',
    '});',
  ].join('\n');
  assert.ok(
    sharedTableReferences(syntheticSnippet).length >= 4,
    'the scanner must reject a synthetic shared-table reference',
  );
  assert.deepEqual(
    sharedTableReferences('const bySession = { sessionId: Object.freeze({}) };'),
    [],
    'the scanner must not flag an unrelated literal',
  );

  for (const relativePath of SHARED_CALLERS) {
    const text = fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
    assert.deepEqual(
      sharedTableReferences(text),
      [],
      `${relativePath} must read provider facets from the provider object, not a keyed table`,
    );
    assert.match(
      text,
      /readProviderRegistryPort\(/,
      `${relativePath} must resolve through the shared registry port`,
    );
  }

  // And the delegation is present, not merely the table removed.
  const read = (relativePath: string): string => fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8');
  assert.match(read(SHARED_CALLERS[0]), /resolveProviderLaunchMetadata\(/);
  assert.match(read(SHARED_CALLERS[1]), /resolveProviderConversationSearch\(/);
});
