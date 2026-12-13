/**
 * The fake provider's contract criterion.
 *
 * WHAT THIS MEASURES. `gap-provider-fake-change-impact` is a change-impact
 * budget, not a feature: a new provider is added the way a real one would be
 * (adapter package + one registry row + a capability declaration) and the
 * criterion states where the edit actually landed. Three readings:
 *
 *  1. the fixture really loads through `providerRegistry` — the product's own
 *     resolution path — and its facets answer from static fixtures;
 *  2. a parameterized facet contract walks EVERY registered provider, the fake
 *     included, so a provider added later is covered without editing a sibling
 *     provider's bespoke assertions;
 *  3. a fresh, non-test process imports the registry and does NOT list the
 *     fixture, which is what "production never sees it" means operationally
 *     (the fixture's registration is reachable only from `tests/`).
 *
 * Runner: `npx tsx --tsconfig server/tsconfig.json --test <this file>`
 * (the command AC1 names). No CLI, process or socket is consulted.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FAKE_PREDEFINED_MODELS,
  FAKE_PROVIDER_DESCRIPTOR,
  FAKE_PROVIDER_ID,
  FAKE_TRANSCRIPT_ROWS,
} from '@/modules/providers/list/fake/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import type { IProvider } from '@/shared/interfaces.js';

import { installFakeProviderFixture } from './fixtures/fake-provider/index.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../../..');
const REGISTRY_MODULE = './server/modules/providers/provider.registry.ts';

const fixture = installFakeProviderFixture();
after(() => fixture.unregister());

/** Every facet `IProvider` requires, as the names a contract reader checks. */
const REQUIRED_FACETS: ReadonlyArray<readonly [keyof IProvider, readonly string[]]> = [
  ['runtime', ['run', 'abort']],
  ['models', ['getSupportedModels', 'getCurrentActiveModel']],
  ['mcp', ['listServers', 'listServersForScope', 'upsertServer', 'removeServer']],
  ['auth', ['getStatus']],
  ['skills', ['listSkills', 'addSkills', 'removeSkill']],
  ['sessions', ['normalizeMessage', 'fetchHistory']],
  ['sessionSynchronizer', ['synchronize', 'synchronizeFile']],
];

test('(AC1) the fixture is loaded by the SAME registry the product resolves against', () => {
  const listed = providerRegistry.listProviders().filter(
    (provider) => String(provider.id) === FAKE_PROVIDER_ID,
  );
  assert.equal(listed.length, 1, 'exactly one registry row for the fixture');
  assert.equal(
    providerRegistry.resolveProvider(FAKE_PROVIDER_ID),
    fixture.provider,
    'resolution answers the registered instance, not a second construction',
  );

  // One registration point: a second install of the same id is refused rather
  // than shadowing the row a later assertion in this process resolves.
  assert.throws(
    () => providerRegistry.registerTestProvider(fixture.provider),
    (error: unknown) =>
      typeof error === 'object'
      && error !== null
      && (error as { code?: string }).code === 'PROVIDER_ALREADY_REGISTERED',
  );
});

test('(AC1) fake capabilities: per-run only, declared through the capability matrix', () => {
  const declared = providerCapabilitiesService.getRuntimeProviderCapabilities(FAKE_PROVIDER_ID);
  assert.ok(declared, 'the fixture declares its lifecycle facts');
  assert.deepEqual(declared.lifecycleModes, ['per-run']);
  assert.equal(declared.defaultLifecycleMode, 'per-run');
  assert.equal(declared.multiplexedHost, false);
  assert.equal(declared.residentFeatures, undefined, 'a per-run fixture claims no resident process');

  assert.deepEqual(providerCapabilitiesService.resolveLifecycleModes(FAKE_PROVIDER_ID), ['per-run']);
  assert.equal(providerCapabilitiesService.resolveDefaultLifecycleMode(FAKE_PROVIDER_ID), 'per-run');
});

test('(AC1) fake models/sessions/shell answer from static fixtures', async () => {
  // Models: the fixture catalog is returned unchanged, and the default names a
  // row the catalog carries (the shape every provider's picker relies on).
  assert.deepEqual(await fixture.provider.models.getSupportedModels(), FAKE_PREDEFINED_MODELS);
  assert.ok(FAKE_PREDEFINED_MODELS.OPTIONS.length > 0);
  assert.ok(
    FAKE_PREDEFINED_MODELS.OPTIONS.some((option) => option.value === FAKE_PREDEFINED_MODELS.DEFAULT),
    'DEFAULT must name one of OPTIONS',
  );
  assert.deepEqual(await fixture.provider.models.getCurrentActiveModel(), {
    model: FAKE_PREDEFINED_MODELS.DEFAULT,
  });

  // Sessions: a raw fixture row normalizes through the provider's own entry
  // point, and history is the fixture — never a file read.
  assert.equal(fixture.provider.sessions.transcriptFileBacked, false);
  const [firstRow] = FAKE_TRANSCRIPT_ROWS;
  assert.deepEqual(fixture.provider.sessions.normalizeMessage(firstRow, 'fixture-session'), [
    {
      id: firstRow.id,
      sessionId: 'fixture-session',
      timestamp: firstRow.timestamp,
      provider: FAKE_PROVIDER_ID,
      kind: 'text',
      role: firstRow.role,
      content: firstRow.text,
    },
  ]);
  assert.deepEqual(fixture.provider.sessions.normalizeMessage({ unexpected: true }, null), []);

  const history = await fixture.provider.sessions.fetchHistory('fixture-session');
  assert.equal(history.total, FAKE_TRANSCRIPT_ROWS.length);
  assert.equal(history.messages.length, FAKE_TRANSCRIPT_ROWS.length);
  assert.equal(history.hasMore, false);
  assert.equal(history.messages[0]?.content, firstRow.text);
  assert.equal(history.messages[0]?.provider, FAKE_PROVIDER_ID);

  const page = await fixture.provider.sessions.fetchHistory('fixture-session', { offset: 1, limit: 1 });
  assert.equal(page.messages.length, 1);
  assert.equal(page.startIndex, 1);
  assert.equal(page.hasMore, false);
  assert.equal(page.messages[0]?.content, FAKE_TRANSCRIPT_ROWS[1]?.text);

  // Shell: a pure command line, no process.
  assert.equal(fixture.provider.shell?.displayName, 'Fake');
  assert.equal(fixture.provider.shell?.launchCommand({}), 'fake');
  assert.equal(
    fixture.provider.shell?.launchCommand({ resumeSessionId: 'abc-123' }),
    'fake --resume "abc-123"',
  );
  assert.equal(fixture.provider.shell?.launchCommand({ initialCommand: 'fake --flag' }), 'fake --flag');

  // Auth/MCP/skills/synchronizer are empty readings, not failures.
  assert.deepEqual(await fixture.provider.auth.getStatus(), {
    installed: false,
    provider: FAKE_PROVIDER_ID,
    authenticated: false,
    email: null,
    method: null,
  });
  assert.deepEqual(await fixture.provider.mcp.listServers(), { user: [], local: [], project: [] });
  assert.deepEqual(await fixture.provider.mcp.listServersForScope('user'), []);
  assert.deepEqual(await fixture.provider.skills.listSkills(), []);
  assert.equal(await fixture.provider.sessionSynchronizer.synchronize(), 0);
  assert.equal(await fixture.provider.sessionSynchronizer.synchronizeFile('fixture.jsonl'), null);
});

test('(AC1) the fake runtime fails closed instead of accepting a dispatch', () => {
  assert.throws(
    () => fixture.provider.runtime.run(
      'hello',
      {},
      undefined as never,
      undefined as never,
    ),
    (error: unknown) =>
      typeof error === 'object'
      && error !== null
      && (error as { code?: string }).code === 'FAKE_PROVIDER_NO_RUNTIME',
  );
  assert.equal(fixture.provider.runtime.abort('fixture-session'), false);
});

test('(AC4) parameterized facet contract covers every registered provider, fixture included', async () => {
  const providers = providerRegistry.listProviders();
  const ids = providers.map((provider) => String(provider.id)).sort();
  assert.ok(ids.includes(FAKE_PROVIDER_ID), `fixture is one of the loop's cases: ${ids.join(',')}`);

  for (const provider of providers) {
    assert.equal(typeof provider.id, 'string');
    assert.ok(provider.id.length > 0, 'every provider states an id');

    for (const [facetName, members] of REQUIRED_FACETS) {
      const facet = provider[facetName] as unknown as Record<string, unknown> | undefined;
      assert.ok(facet && typeof facet === 'object', `${provider.id}: missing facet "${String(facetName)}"`);
      for (const member of members) {
        assert.equal(
          typeof facet[member],
          'function',
          `${provider.id}: facet "${String(facetName)}" must expose ${member}()`,
        );
      }
    }

    assert.equal(
      typeof provider.sessions.transcriptFileBacked,
      'boolean',
      `${provider.id}: transcriptFileBacked is a stated fact`,
    );

    // The provider settings seam: a provider that owns a models panel states its
    // mount path and operations as data, so the settings router mounts it without
    // a `provider === '…'` branch. A provider with no such panel simply omits the
    // facet — that absence is a valid case in this loop, not a skip.
    if (provider.settings !== undefined) {
      const surface = provider.settings;
      assert.equal(typeof surface.mountPath, 'string', `${provider.id}: settings.mountPath is data`);
      assert.match(
        surface.mountPath,
        /^[a-z0-9][a-z0-9-]*$/,
        `${provider.id}: the mount path must be one lowercase URL segment`,
      );
      assert.equal(typeof surface.read, 'function', `${provider.id}: settings.read()`);
      assert.equal(typeof surface.write, 'function', `${provider.id}: settings.write()`);
      if (surface.test !== undefined) {
        assert.equal(typeof surface.test, 'function', `${provider.id}: settings.test()`);
      }
    }

    // Lifecycle facts are read through the ONE resolver (union matrix first,
    // runtime declaration second), so the loop covers both kinds of provider
    // without a name branch.
    const modes = providerCapabilitiesService.resolveLifecycleModes(provider.id);
    assert.ok(modes.length > 0, `${provider.id}: no lifecycle mode is declared`);
    assert.ok(
      modes.includes(providerCapabilitiesService.resolveDefaultLifecycleMode(provider.id)),
      `${provider.id}: the default lifecycle mode must be one the provider lists`,
    );
  }

  // The settings surfaces found by the loop are also checked as a set: the
  // registry is the ONE source of mount paths, so a duplicate would make the
  // generic settings router shadow a panel. The fixture deliberately declares
  // none — it is a provider with the optional facet absent, which the loop above
  // accepts rather than skipping.
  const mounts = providers.flatMap((provider) =>
    provider.settings === undefined ? [] : [provider.settings.mountPath],
  );
  assert.equal(new Set(mounts).size, mounts.length, `mount paths must be unique: ${mounts.join(',')}`);
  assert.ok(mounts.includes('codebuddy'), `the real provider's settings panel is in the registry loop: ${mounts.join(',')}`);
  assert.equal(
    providers.find((provider) => String(provider.id) === FAKE_PROVIDER_ID)?.settings,
    undefined,
    'the fixture mounts no settings panel; the loop covers that absence',
  );
});

test('(AC5) a fresh non-test process does not list the fixture', () => {
  const script = `import(${JSON.stringify(REGISTRY_MODULE)}).then((m) => {
  console.log(m.providerRegistry.listProviders().map((provider) => provider.id).sort().join(','));
}).catch((error) => { console.error(error); process.exit(1); });`;

  const output = execFileSync(process.execPath, ['--import', 'tsx', '-e', script], {
    cwd: REPO_ROOT,
    env: { ...process.env, TSX_TSCONFIG_PATH: 'server/tsconfig.json' },
    encoding: 'utf8',
    timeout: 120_000,
  }).trim();
  const ids = output.split(',').filter((id) => id.length > 0);

  assert.ok(ids.includes('claude'), `the child read the real registry: ${output}`);
  assert.ok(!ids.includes(FAKE_PROVIDER_ID), `a fresh process must not list the fixture: ${output}`);
  assert.equal(FAKE_PROVIDER_DESCRIPTOR.testOnly, true);
});
