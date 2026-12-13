#!/usr/bin/env node
// Generates the `architecture` subtree of every `src/modules/i18n/locales/<locale>/common.json`
// from the single source `src/modules/i18n/architectureMessages.json`.
//
// Why this exists: the architecture panel's chrome is translated in 12 locales. Before this
// generator those strings were hand-edited per bundle, so "the panel says X" and "the bundle
// says X" had no single owner, and a translation refresh could silently drop a key or leave a
// stale value behind (the sample task changed `architecture.emptyView.unresolvedFiles` and
// `architecture.source.unresolved` in all 12 locales by hand). Now the catalog is the truth and
// the bundles are its output: change the catalog, run this script, commit both.
//
// The catalog is key-indexed (`architecture.*` minus the `architecture.` prefix → per-locale
// value) and carries two explicit key orders: one for `en`, one shared by the other 11 locales.
// English owns renderer-only `plantuml.*` keys that the other locales intentionally leave out so
// i18next falls back to English. Keeping the orders in the catalog is what makes the output
// byte-for-byte identical to the committed bundles instead of merely equivalent JSON.
//
// Usage:
//   node scripts/generate-architecture-locales.mjs          # write the 12 bundles
//   node scripts/generate-architecture-locales.mjs --check  # fail if a bundle would change
//
// `--check` is what the completeness test runs, so a hand edit to a bundle is a red test rather
// than a silent divergence.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG_PATH = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'architectureMessages.json');
const LOCALES_DIR = resolve(REPO_ROOT, 'src', 'modules', 'i18n', 'locales');

/**
 * @typedef {Record<string, unknown>} JsonObject
 */

/**
 * Flattens a nested object into dotted leaf keys in insertion order.
 * @param {JsonObject} obj
 * @param {string} [prefix]
 * @param {string[]} [out]
 * @returns {string[]}
 */
function flatten(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix === '' ? key : `${prefix}.${key}`;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      flatten(/** @type {JsonObject} */ (value), path, out);
    } else {
      out.push(path);
    }
  }
  return out;
}

/**
 * Reads a dotted key out of a nested object.
 * @param {unknown} root
 * @param {string} key
 * @returns {unknown}
 */
function valueAt(root, key) {
  let node = root;
  for (const segment of key.split('.')) {
    if (node === null || typeof node !== 'object') return undefined;
    node = /** @type {JsonObject} */ (node)[segment];
  }
  return node;
}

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
 * Renders one locale's architecture subtree from the catalog.
 * @param {any} catalog
 * @param {string} locale
 * @returns {JsonObject}
 */
function renderArchitecture(catalog, locale) {
  const orderName = catalog.orderFor[locale];
  if (typeof orderName !== 'string') throw new Error(`catalog has no order for locale ${locale}`);
  const order = catalog.orders[orderName];
  if (!Array.isArray(order)) throw new Error(`catalog order ${orderName} is missing`);

  /** @type {JsonObject} */
  const architecture = {};
  for (const key of order) {
    const entry = catalog.messages[key];
    const value = entry === undefined ? undefined : entry[locale];
    // A locale without a value keeps the key out of its bundle, so i18next falls back to English.
    if (typeof value === 'string') setAt(architecture, key, value);
  }
  return architecture;
}

/**
 * @param {JsonObject} bundle
 * @param {JsonObject} architecture
 * @returns {string}
 */
function serializeBundle(bundle, architecture) {
  return `${JSON.stringify({ ...bundle, architecture }, null, 2)}\n`;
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
  const catalogLocales = Object.keys(catalog.orderFor).sort();

  if (JSON.stringify(locales) !== JSON.stringify(catalogLocales)) {
    throw new Error(
      `catalog locales ${JSON.stringify(catalogLocales)} do not match locale directories on disk ${JSON.stringify(locales)}`,
    );
  }

  const drifted = [];
  for (const locale of locales) {
    const bundlePath = resolve(LOCALES_DIR, locale, 'common.json');
    const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
    const rendered = serializeBundle(bundle, renderArchitecture(catalog, locale));
    const current = readFileSync(bundlePath, 'utf8');
    if (rendered === current) continue;
    drifted.push(`${locale}/common.json`);
    if (!checkOnly) writeFileSync(bundlePath, rendered);
  }

  if (checkOnly) {
    if (drifted.length > 0) {
      console.error(`architecture locales are stale; run node scripts/generate-architecture-locales.mjs`);
      for (const file of drifted) console.error(`  - ${file}`);
      process.exit(1);
    }
    console.log(`architecture locales match the catalog (${locales.length} locales)`);
    return;
  }

  if (drifted.length === 0) {
    console.log(`architecture locales already match the catalog (${locales.length} locales, no changes)`);
    return;
  }
  console.log(`wrote ${drifted.length} of ${locales.length} architecture locale bundles:`);
  for (const file of drifted) console.log(`  - ${file}`);
}

const invokedPath = process.argv[1] === undefined ? '' : resolve(process.argv[1]);
if (invokedPath === fileURLToPath(import.meta.url)) main();

export { renderArchitecture, serializeBundle, flatten, valueAt, setAt };
