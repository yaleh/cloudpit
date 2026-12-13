#!/usr/bin/env node
// Generates the provider-scoped subtree of every `src/modules/i18n/locales/<locale>/chat.json`
// and `settings.json` from the single source `src/modules/i18n/providerMessages.json`.
//
// Why this exists: the provider surfaces (permission modes, model pickers, the AGY custom
// endpoint, the provider account/MCP rows) are translated in 12 locales, but before this
// generator every provider string was hand-edited per bundle. That made "the provider panel
// says X" and "the bundle says X" two independent facts, and the three provider integration
// tasks (agy M5, codebuddy M4, dsh M3) each had to touch 12 locale files by hand just to add
// a display name or a permission-mode label. Now the catalog is the truth and the bundles are
// its output: change the catalog, run this script, commit both.
//
// The catalog is a per-namespace, key-indexed table (`<chat|settings>` → dotted provider key →
// per-locale value). It owns only the keys that are complete across all 12 locales; a panel
// that is still English-only (or a provider entry a subset of locales never translated) stays
// out of the catalog and is reported as the boundary, so the completeness reading cannot claim
// a translation that does not exist.
//
// The provider keys are nested inside the bundles, not appended as one block. The generator
// therefore sets each key in place on a parsed copy of the committed bundle: an existing key
// keeps its position (JS object assignment does not reorder), a new key is appended to its
// parent object, and both outcomes are deterministic. That is what makes the output
// byte-for-byte identical to the committed bundles instead of merely equivalent JSON, and what
// makes a second run a no-op.
//
// Usage:
//   node scripts/generate-provider-locales.mjs          # write the 12 chat/settings bundles
//   node scripts/generate-provider-locales.mjs --check  # fail if a bundle would change
//
// `--check` is what the completeness test runs, so a hand edit to a provider key is a red
// test rather than a silent divergence.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_PATH = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'providerMessages.json');
const LOCALES_DIR = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'locales');

/** The namespaces the catalog owns, in generation order. */
const NAMESPACES = ['chat', 'settings'];

/**
 * @typedef {Record<string, unknown>} JsonObject
 */

/**
 * Writes a value at a dotted key, creating intermediate objects in first-seen order.
 * @param {JsonObject} root
 * @param {string} key
 * @param {string} value
 * @returns {void}
 */
function setAt(root, key, value) {
  const segments = key.split('.');
  let node = root;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index];
    if (node[segment] === null || typeof node[segment] !== 'object') node[segment] = {};
    node = /** @type {JsonObject} */ (node[segment]);
  }
  node[segments[segments.length - 1]] = value;
}

/**
 * Applies one namespace's catalog entries to a parsed bundle, returning the bundle unchanged
 * for any key a locale does not declare (a locale without a value keeps the key out of its
 * bundle, so i18next falls back to English).
 * @param {JsonObject} bundle
 * @param {Record<string, Record<string, string>>} messages
 * @param {string} locale
 * @returns {JsonObject}
 */
function renderNamespace(bundle, messages, locale) {
  for (const [key, entry] of Object.entries(messages)) {
    const value = entry[locale];
    if (typeof value === 'string') setAt(bundle, key, value);
  }
  return bundle;
}

/**
 * @param {JsonObject} bundle
 * @returns {string}
 */
function serializeBundle(bundle) {
  return `${JSON.stringify(bundle, null, 2)}\n`;
}

/**
 * Discovers the locale directories on disk, so a locale added without a catalog entry fails loudly.
 * @returns {string[]}
 */
function localesOnDisk() {
  return readdirSync(LOCALES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function main() {
  const checkOnly = process.argv.includes('--check');
  /** @type {any} */
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));
  const locales = localesOnDisk();
  const catalogLocales = [...new Set(
    NAMESPACES.flatMap((ns) => Object.values(catalog.namespaces?.[ns]?.messages ?? {}).flatMap((entry) => Object.keys(entry))),
  )].sort();

  if (JSON.stringify(locales) !== JSON.stringify(catalogLocales)) {
    throw new Error(
      `catalog locales ${JSON.stringify(catalogLocales)} do not match locale directories on disk ${JSON.stringify(locales)}`,
    );
  }

  const drifted = [];
  for (const namespace of NAMESPACES) {
    const messages = catalog.namespaces?.[namespace]?.messages;
    if (messages === undefined) throw new Error(`catalog has no ${namespace} namespace`);
    for (const locale of locales) {
      const bundlePath = resolve(LOCALES_DIR, locale, `${namespace}.json`);
      const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
      const rendered = serializeBundle(renderNamespace(bundle, messages, locale));
      const current = readFileSync(bundlePath, 'utf8');
      if (rendered === current) continue;
      drifted.push(`${locale}/${namespace}.json`);
      if (!checkOnly) writeFileSync(bundlePath, rendered);
    }
  }

  if (checkOnly) {
    if (drifted.length > 0) {
      console.error('provider locales are stale; run node scripts/generate-provider-locales.mjs');
      for (const file of drifted) console.error(`  - ${file}`);
      process.exit(1);
    }
    console.log(`provider locales match the catalog (${locales.length} locales × ${NAMESPACES.length} namespaces)`);
    return;
  }

  if (drifted.length === 0) {
    console.log(`provider locales already match the catalog (${locales.length} locales × ${NAMESPACES.length} namespaces, no changes)`);
    return;
  }
  console.log(`wrote ${drifted.length} provider locale bundle(s):`);
  for (const file of drifted) console.log(`  - ${file}`);
}

const invokedPath = process.argv[1] === undefined ? '' : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) main();

export { renderNamespace, serializeBundle, setAt };
