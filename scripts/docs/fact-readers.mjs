/**
 * Code readers shared by the docs checks: provider ids, locale codes, package version, settings and
 * workspace tab ids, and Markdown table extraction. Every check reads the live code on each run,
 * so a new provider, locale or tab is seen without editing a list.
 */

import fs from 'node:fs';
import path from 'node:path';

export const REGISTRY_FILE = 'server/modules/providers/provider.registry.ts';
export const UNION_FILE = 'server/shared/types/provider-message.ts';
export const LOCALES_DIR = 'src/modules/i18n/locales';

/** @param {string} root @param {string} relative @returns {string} */
export function readText(root, relative) {
  const file = path.join(root, relative);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

/** @param {string} source @param {RegExp} pattern @returns {string[]} */
export function uniqueMatches(source, pattern) {
  /** @type {string[]} */
  const values = [];
  for (const match of source.matchAll(pattern)) {
    if (!values.includes(match[1])) values.push(match[1]);
  }
  return values;
}

/**
 * The provider ids the code declares: the `LLMProvider` union is the product list and the registry
 * must register exactly those. Two sources, so a union entry without an implementation is a
 * finding rather than a silently shorter list.
 */
/** @param {string} root @returns {{ union: string[], registry: string[] }} */
export function readProviderIds(root) {
  const unionSource = readText(root, UNION_FILE);
  const registrySource = readText(root, REGISTRY_FILE);
  const unionMatch = /export type LLMProvider = ([^;]+);/.exec(unionSource);
  const union = uniqueMatches(unionMatch ? unionMatch[1] : '', /'([a-z][a-z0-9]*)'/g);
  const registry = uniqueMatches(registrySource, /^\s{2}([a-z][a-z0-9]*):\s*new\s+[A-Z]\w*Provider\(/gm);
  return { union, registry };
}

/** Locale directory names under `src/modules/i18n/locales`, sorted. */
/** @param {string} root @returns {string[]} */
export function readLocaleCodes(root) {
  try {
    return fs
      .readdirSync(path.join(root, LOCALES_DIR), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/** @param {string} root @returns {string} */
export function readPackageVersion(root) {
  try {
    const parsed = JSON.parse(readText(root, 'package.json'));
    return typeof parsed.version === 'string' ? parsed.version : '';
  } catch {
    return '';
  }
}

/** One settings tab as the registry declares it: id, English label and group, in array order. */
/** @typedef {{ id: string, label: string, group: string }} SettingsTabFact */

/**
 * The settings tabs the ONE registry declares, in its array order.
 *
 * The registry writes one entry per line (`{ id: '…', labelKey: '…', defaultLabel: '…', …,
 * group: '…', … }`), so the reader takes the ordered lines rather than a second list. A tree
 * without the registry file (a docs-check fixture) yields `[]`; callers skip the pin then.
 */
/** @param {string} root @returns {SettingsTabFact[]} */
export function readSettingsTabs(root) {
  const source = readText(root, 'src/shared/settingsTabRegistry.ts');
  /** @type {SettingsTabFact[]} */
  const tabs = [];
  for (const line of source.split('\n')) {
    const match = /^\s*\{\s*id:\s*'([A-Za-z]+)',\s*labelKey:\s*'[^']+',\s*defaultLabel:\s*'([^']+)',.*\bgroup:\s*'([a-z]+)'/.exec(line);
    if (match !== null) tabs.push({ id: match[1], label: match[2], group: match[3] });
  }
  return tabs;
}

/** @param {string} root @returns {string[]} */
export function readSettingsIds(root) {
  // The settings tab list lives in the shared leaf registry the sidebar and command
  // palette render (previously a second list in SettingsSidebar.tsx); one reader, one source.
  return readSettingsTabs(root).map((tab) => tab.id);
}

/** @param {string} root @returns {string[]} */
export function readWorkspaceIds(root) {
  return uniqueMatches(
    readText(root, 'src/modules/project-workspace/WorkspaceTabs.tsx'),
    /\{\s*id:\s*'([a-z][A-Za-z]*)'/g,
  );
}

/** Backticked provider ids in the Markdown table whose header cell equals `header`. */
/** @param {string} markdown @param {string} header @returns {string[]} */
export function tableIdsByHeader(markdown, header) {
  /** @type {string[]} */
  const ids = [];
  let column = -1;
  for (const line of markdown.split('\n')) {
    if (!line.trim().startsWith('|')) {
      if (column !== -1) break;
      continue;
    }
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (column === -1) {
      const index = cells.findIndex((cell) => cell.toLowerCase() === header.toLowerCase());
      if (index !== -1) column = index;
      continue;
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    const match = /^`([a-z][a-z0-9]*)`$/.exec(cells[column] ?? '');
    if (match) ids.push(match[1]);
  }
  return ids;
}
