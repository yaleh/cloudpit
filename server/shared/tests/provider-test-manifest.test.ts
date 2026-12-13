/**
 * The provider/lifecycle e2e test-manifest contract.
 *
 * `e2e/support/provider-test-manifest.mjs` is the single declaration of the provider /
 * lifecycle e2e assets a Playwright selection needs, and `playwright.config.ts` derives
 * every selection consequence from it. This criterion pins the two properties that make
 * the declaration worth having:
 *
 *   1. **The config names no provider spec.** Adding a provider/lifecycle criterion must
 *      be a manifest entry plus its spec — never an edit to `playwright.config.ts`. The
 *      config therefore carries no literal spec filename and no per-spec selection
 *      boolean; it reads `selectedProviderEntries(selectedSpecFiles())` and nothing else.
 *   2. **The manifest injects what the assets read.** A fake transport that reads an
 *      environment variable the manifest forgets to set would start with a silently
 *      empty channel (an empty `CODEX_FAKE_READINGS`, a zero hold), and the criterion
 *      would measure the fixture's absence rather than the product. Every
 *      `process.env.X` read by a declared asset must be a key the entry injects.
 *
 * The module is imported through a COMPUTED file URL, not a static specifier: a static
 * import would drag `e2e/support/**` into the server build program (`server/tsconfig`
 * follows imports), and the e2e tree is not part of the server's emitted output. The
 * runtime import is the same module Playwright loads, so the assertions read the real
 * declaration.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '../../..');
const MANIFEST_PATH = path.join(REPO_ROOT, 'e2e', 'support', 'provider-test-manifest.mjs');
const CONFIG_PATH = path.join(REPO_ROOT, 'playwright.config.ts');

/** The entry shape the manifest declares (kept structural so the runtime import needs no types). */
type ProviderTestEntry = {
  id: string;
  provider: string;
  spec: string;
  assets: string[];
  seed: (dataDir: string) => void;
  serverEnv: (dataDir: string) => Record<string, string>;
  specEnv: (dataDir: string) => Record<string, string>;
  pathPrefixes: (dataDir: string) => string[];
};

type ManifestModule = {
  PROVIDER_TEST_MANIFEST: ProviderTestEntry[];
  selectedProviderEntries: (specFiles: readonly string[]) => ProviderTestEntry[];
  providerEntryForSpec: (spec: string) => ProviderTestEntry | undefined;
};

const manifest = (await import(pathToFileURL(MANIFEST_PATH).href)) as ManifestModule;

test('(manifest) every entry names an existing spec and existing checked-in assets', () => {
  assert.ok(Array.isArray(manifest.PROVIDER_TEST_MANIFEST), 'the manifest must export an array of entries');
  assert.ok(manifest.PROVIDER_TEST_MANIFEST.length > 0, 'the manifest must declare at least one criterion');

  const ids = new Set<string>();
  for (const entry of manifest.PROVIDER_TEST_MANIFEST) {
    assert.match(entry.id, /^[a-z0-9-]+$/, `entry id must be a stable slug: ${entry.id}`);
    assert.ok(!ids.has(entry.id), `entry id must be unique: ${entry.id}`);
    ids.add(entry.id);
    assert.ok(entry.provider.length > 0, `${entry.id}: provider must not be empty`);
    assert.match(entry.spec, /\.spec\.ts$/, `${entry.id}: spec must name an e2e *.spec.ts file`);

    const specPath = path.join(REPO_ROOT, 'e2e', entry.spec);
    assert.ok(fs.existsSync(specPath), `${entry.id}: spec does not exist: e2e/${entry.spec}`);

    assert.ok(entry.assets.length > 0, `${entry.id}: an entry must declare the assets it drives`);
    for (const asset of entry.assets) {
      assert.ok(!path.isAbsolute(asset), `${entry.id}: asset must be repo-relative, got ${asset}`);
      assert.ok(fs.existsSync(path.join(REPO_ROOT, asset)), `${entry.id}: declared asset does not exist: ${asset}`);
    }
  }
});

test('(selection) the config derives selection from the manifest and names no provider spec itself', () => {
  const config = fs.readFileSync(CONFIG_PATH, 'utf8');

  assert.ok(
    config.includes("from './e2e/support/provider-test-manifest.mjs'"),
    'playwright.config.ts must import the provider test manifest',
  );
  assert.ok(
    config.includes('selectedProviderEntries(selectedSpecFiles())'),
    'playwright.config.ts must derive the selection from selectedSpecFiles() through the manifest',
  );

  // The load-bearing assertion: adding a criterion is a manifest edit. If the config
  // names a spec, that criterion still needs a config edit and this task regressed.
  for (const entry of manifest.PROVIDER_TEST_MANIFEST) {
    assert.ok(
      !config.includes(entry.spec),
      `playwright.config.ts names "${entry.spec}" literally; that criterion still needs a config edit`,
    );
  }

  // The two inline seams this migration removed. Re-introducing either would re-couple
  // the config to one criterion's fixtures.
  assert.ok(!config.includes('codexResidentSelection'), 'the per-criterion selection boolean must not return');
  assert.ok(!config.includes('seedCodexResidentWorkspace'), 'the per-criterion seeding function must not return');
});

test('(env) a declared asset reads only environment keys the manifest injects', () => {
  const dataDir = path.join(REPO_ROOT, 'node_modules', '.cache', 'provider-test-manifest-check');
  for (const entry of manifest.PROVIDER_TEST_MANIFEST) {
    const injected = new Set([
      ...Object.keys(entry.serverEnv(dataDir)),
      ...Object.keys(entry.specEnv(dataDir)),
    ]);

    for (const asset of entry.assets) {
      const source = fs.readFileSync(path.join(REPO_ROOT, asset), 'utf8');
      const read = new Set(
        [...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map((match) => match[1]),
      );
      for (const key of read) {
        assert.ok(
          injected.has(key),
          `${entry.id}: ${asset} reads process.env.${key}, but the manifest entry injects no such key`,
        );
      }
    }
  }
});

test('(new spec) selection is set membership over the manifest, so a new entry needs no config change', () => {
  assert.deepEqual(manifest.selectedProviderEntries([]), [], 'an empty selection names no provider criterion');
  assert.deepEqual(
    manifest.selectedProviderEntries(['some-unrelated.spec.ts']),
    [],
    'a spec no entry declares must not be selected',
  );

  for (const entry of manifest.PROVIDER_TEST_MANIFEST) {
    assert.deepEqual(
      manifest.selectedProviderEntries([entry.spec]).map((selected) => selected.id),
      [entry.id],
      `${entry.spec} must select exactly its own entry`,
    );
    assert.equal(manifest.providerEntryForSpec(entry.spec)?.id, entry.id, 'the per-spec lookup must agree');
  }

  // A full-tree selection names every spec, so every manifest entry is selected and no
  // other consequence is derived from which files happened to be named.
  const fullTree = manifest.PROVIDER_TEST_MANIFEST.map((entry) => entry.spec);
  assert.deepEqual(
    manifest.selectedProviderEntries(fullTree).map((selected) => selected.id),
    manifest.PROVIDER_TEST_MANIFEST.map((entry) => entry.id),
    'a full-tree selection must select every manifest entry',
  );
});
