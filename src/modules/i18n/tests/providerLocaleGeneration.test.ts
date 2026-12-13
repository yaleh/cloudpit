import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Provider-scoped i18n is generated from a single catalog, not hand-edited per bundle.
 *
 * The provider surfaces (permission modes, model pickers, the AGY custom endpoint, the provider
 * account / MCP rows) are translated in 12 locales. Before `providerMessages.json` every provider
 * string was hand-edited in 12 `chat.json` / `settings.json` files, so the three provider
 * integration tasks (agy M5, codebuddy M4, dsh M3) each had to touch 12 locale files just to add
 * a display name or a permission-mode label — "the provider panel says X" and "the bundle says X"
 * were two independent facts. This test pins the single source:
 *
 *   - the catalog owns exactly the provider-scoped keys that are complete across all 12 locales
 *     (missing 0 for every language; a panel that is still English-only is the explicit boundary,
 *     not silently claimed);
 *   - every catalog value equals the value in every bundle (a hand edit to a bundle reds here);
 *   - the generator `--check` reproduces the committed bundles byte-for-byte (idempotent).
 *
 * The provider-scoped predicate is mechanical — provider-keyed maps (`messageTypes.<provider>`,
 * `agents.account.<provider>`, `mcpServers.description.<provider>`) plus the provider namespaces
 * (`codex`, `agy`, `permissions.codex`, `agyCustomEndpoint`, …) — so a new provider key that
 * lands in all 12 bundles without joining the catalog is red here, and a provider key that is
 * only translated in a subset is reported as the boundary rather than dropped from view.
 *
 * Resolved from the vitest process cwd (the repo root), the way the other filesystem-reading
 * tests in this repo do it: under vitest's jsdom environment `import.meta.url` is not a file: URL.
 */
const REPO_ROOT = process.cwd();
const LOCALES_DIR = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'locales');
const CATALOG_PATH = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'providerMessages.json');
const GENERATOR = resolve(REPO_ROOT, 'scripts', 'generate-provider-locales.mjs');

/** Mirrors PROVIDER_ORDER in src/shared/constants.ts — the shipped closed set. */
const PROVIDER_IDS = ['claude', 'codex', 'cursor', 'opencode', 'codebuddy', 'agy', 'dsh'];

/** Namespaces whose whole subtree is provider-owned. */
const NAMESPACE_PREFIXES: Record<string, string[]> = {
  chat: ['codex.', 'agy.'],
  settings: [
    'permissions.codex.',
    'codebuddyModels.',
    'dshProfile.',
    'agyCustomEndpoint.',
    'agyServiceProfiles.',
  ],
};

/** Provider-keyed maps: the key segment after the prefix is a provider id. */
const MAP_PREFIXES: Record<string, string[]> = {
  chat: ['messageTypes.'],
  settings: ['agents.account.', 'mcpServers.description.'],
};

/** The namespaces the catalog owns, in generation order. */
const NAMESPACES = ['chat', 'settings'];

/** A dotted key under a namespace is provider-scoped when its path names a provider. */
function isProviderScoped(namespace: string, key: string): boolean {
  for (const prefix of NAMESPACE_PREFIXES[namespace] ?? []) {
    if (key.startsWith(prefix)) return true;
  }
  for (const prefix of MAP_PREFIXES[namespace] ?? []) {
    if (!key.startsWith(prefix)) continue;
    const segment = key.slice(prefix.length).split('.')[0];
    if (PROVIDER_IDS.includes(segment)) return true;
  }
  return false;
}

type JsonObject = Record<string, unknown>;

/** Flattens a nested object into dotted leaf keys in insertion order. */
function flatten(obj: JsonObject, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flatten(value as JsonObject, path, out);
    } else {
      out[path] = value;
    }
  }
  return out;
}

/** Reads a dotted key out of a parsed bundle; `undefined` when any segment is absent. */
function valueAt(bundle: JsonObject, key: string): unknown {
  return key.split('.').reduce<unknown>((node, segment) => {
    if (node === null || typeof node !== 'object') return undefined;
    return (node as Record<string, unknown>)[segment];
  }, bundle);
}

/** The shipped locale directories, read from disk so a new pack joins the contract by existing. */
function localeDirs(): string[] {
  return readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/** Every provider-scoped leaf key in one namespace bundle, flattened. */
function providerKeysInBundle(namespace: string, bundle: JsonObject): string[] {
  return Object.keys(flatten(bundle)).filter((key) => isProviderScoped(namespace, key)).sort();
}

/** Loads every locale's parsed bundle for one namespace. */
function bundlesFor(namespace: string, locales: string[]): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const locale of locales) {
    out[locale] = JSON.parse(readFileSync(join(LOCALES_DIR, locale, `${namespace}.json`), 'utf8')) as JsonObject;
  }
  return out;
}

/**
 * The reasons a bundle fails one catalog key's contract; an empty array means it passes. Returning
 * the reason rather than a boolean lets the positive controls below prove the checker can go red.
 */
function driftProblems(
  catalog: Record<string, Record<string, string>>,
  locale: string,
  bundle: JsonObject,
): string[] {
  const problems: string[] = [];
  for (const [key, entry] of Object.entries(catalog)) {
    const expected = entry[locale];
    if (typeof expected !== 'string') {
      problems.push(`${locale}: catalog has no value for ${key}`);
      continue;
    }
    const actual = valueAt(bundle, key);
    if (actual !== expected) {
      problems.push(`${locale}: ${key} is ${JSON.stringify(actual)}, catalog says ${JSON.stringify(expected)}`);
    }
  }
  return problems;
}

type Catalog = { namespaces: Record<string, { messages: Record<string, Record<string, string>> }> };

describe('provider-scoped i18n is generated from a single catalog', () => {
  const locales = localeDirs();
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as Catalog;

  it('discovers all 12 locale directories on disk (not a sampled subset)', () => {
    expect(locales.length, `locale directories found: ${JSON.stringify(locales)}`).toBeGreaterThanOrEqual(12);
    expect(locales).toContain('en');
  });

  it('catalog covers every provider-scoped key that is complete in all 12 locales (missing 0)', () => {
    const offenders: string[] = [];
    for (const namespace of NAMESPACES) {
      const bundles = bundlesFor(namespace, locales);
      // Union across every locale, so a key a non-English locale alone carries is still seen.
      const providerKeys = [
        ...new Set(locales.flatMap((locale) => providerKeysInBundle(namespace, bundles[locale]))),
      ].sort();
      const complete = providerKeys.filter((key) =>
        locales.every((locale) => typeof valueAt(bundles[locale], key) === 'string'),
      );
      const catalogKeys = Object.keys(catalog.namespaces[namespace]?.messages ?? {}).sort();

      // Single source: the catalog owns exactly the 12-locale-complete provider surface. A new
      // provider key added to all bundles but not the catalog is red here; so is a catalog key
      // that a bundle does not carry.
      const missingFromCatalog = complete.filter((key) => !catalogKeys.includes(key));
      const extraInCatalog = catalogKeys.filter((key) => !complete.includes(key));
      for (const key of missingFromCatalog) offenders.push(`${namespace}: ${key} is complete in all locales but not in the catalog`);
      for (const key of extraInCatalog) offenders.push(`${namespace}: ${key} is cataloged but not complete across all locales`);

      // Every declared (key, locale) pair must be a non-empty string.
      for (const key of catalogKeys) {
        for (const locale of locales) {
          const value = catalog.namespaces[namespace].messages[key]?.[locale];
          if (typeof value !== 'string' || value.trim().length === 0) {
            offenders.push(`${namespace}: ${key} has no non-empty value for ${locale}`);
          }
        }
      }

      const missingReadings = Object.fromEntries(
        locales.map((locale) => [
          locale,
          catalogKeys.filter((key) => typeof catalog.namespaces[namespace].messages[key]?.[locale] !== 'string').length,
        ]),
      );
      expect(missingReadings, `${namespace} missing-per-locale`).toEqual(
        Object.fromEntries(locales.map((locale) => [locale, 0])),
      );
    }
    expect(offenders).toEqual([]);
  });

  it('every catalog value equals the value in every bundle (no hand-edited provider key)', () => {
    const offenders: string[] = [];
    for (const namespace of NAMESPACES) {
      const bundles = bundlesFor(namespace, locales);
      const messages = catalog.namespaces[namespace]?.messages ?? {};
      for (const locale of locales) {
        offenders.push(...driftProblems(messages, locale, bundles[locale]));
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the generator reproduces the committed bundles byte-for-byte (idempotent)', () => {
    // The catalog is the truth; the 24 provider subtrees are its output. Running the generator in
    // check mode makes "somebody edited a bundle directly" and "a stale bundle was committed" a red
    // test here instead of a divergence nobody notices until a locale is re-translated.
    const result = spawnSync(process.execPath, [GENERATOR, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);
    expect(result.stdout).toContain('provider locales match the catalog');
  });

  // Positive controls: the same checkers must reject the two ways a bundle can drift — a value
  // edited in place, and a key the catalog declares that the bundle dropped. If they could not,
  // the cases above would be a green that cannot go red.
  it('rejects a bundle whose value drifted from the catalog (positive control)', () => {
    const messages = { 'codex.modes.default': { en: 'Default' } };
    expect(driftProblems(messages, 'en', { codex: { modes: { default: 'Default' } } })).toEqual([]);
    expect(driftProblems(messages, 'en', { codex: { modes: { default: 'Bypass' } } })).toEqual([
      'en: codex.modes.default is "Bypass", catalog says "Default"',
    ]);
    expect(driftProblems(messages, 'en', {})).toEqual([
      'en: codex.modes.default is undefined, catalog says "Default"',
    ]);
    expect(driftProblems(messages, 'de', {})).toEqual(['de: catalog has no value for codex.modes.default']);
  });

  it('only recognizes provider-scoped keys (positive control)', () => {
    expect(isProviderScoped('chat', 'messageTypes.codebuddy')).toBe(true);
    expect(isProviderScoped('chat', 'messageTypes.user')).toBe(false);
    expect(isProviderScoped('chat', 'codex.modes.default')).toBe(true);
    expect(isProviderScoped('settings', 'agents.account.agy.description')).toBe(true);
    expect(isProviderScoped('settings', 'mcpServers.description.dsh')).toBe(true);
    expect(isProviderScoped('settings', 'permissions.codex.modes.default.title')).toBe(true);
    expect(isProviderScoped('settings', 'permissions.title')).toBe(false);
  });
});
