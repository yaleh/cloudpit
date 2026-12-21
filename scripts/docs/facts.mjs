/**
 * Fact pins for `scripts/docs-check.mjs --scope facts`.
 *
 * WHY IT EXISTS. Product copy drifts silently: a new provider or locale lands in code and the
 * docs keep claiming seven agents or twelve languages; a version bump leaves the documented
 * `/health` reading stale; an old-narrative number returns; a screenshot appears without a
 * manifest entry. Every pin reads its value from the code on each run — the provider registry,
 * `src/modules/i18n/locales`, `package.json`, the screenshot directory — and names the doc file
 * that has to change. No literal count is stored here.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { collectMarkdownFiles } from './images.mjs';
import { validateSettingsDocs } from './settings-facts.mjs';
import {
  LOCALES_DIR,
  REGISTRY_FILE,
  readLocaleCodes,
  readPackageVersion,
  readProviderIds,
  readText,
  tableIdsByHeader,
  uniqueMatches,
} from './fact-readers.mjs';

export { readLocaleCodes, readPackageVersion, readProviderIds, readSettingsIds, readWorkspaceIds } from './fact-readers.mjs';

/** Old narrative that must not come back into product documentation. */
export const FORBIDDEN_OLD_NARRATIVE = ['2,200 non-merge', '930 changed files', 'Claude Code UI'];

const STATE_TABLE = 'docs/README.i18n.md';
const DIAGNOSTICS_DOC = 'docs/admin/diagnostics.md';
const MANIFEST_FILE = 'docs/screenshots/manifest.json';
const SHOT_DIR = 'docs/screenshots';

/**
 * Site assets that live beside the gallery screenshots but are not captures. The GitHub social
 * preview is uploaded by hand in repository Settings and must NOT enter the 16-slug gallery
 * manifest, so the inventory pin excludes it by its exact repo-relative path — any other PNG in
 * the directory is still `screenshot-not-in-manifest`.
 */
const NON_GALLERY_ASSETS = new Set(['docs/screenshots/social-preview.png']);
const TRANSLATION_FILE_RE = /^README\.([a-z]{2}(?:-[A-Za-z]{2})?)\.md$/;

/** @typedef {{ file: string, line: number, target: string, reason: string }} Finding */
/** @typedef {{ findings: Finding[], providers: number, locales: number, version: string }} FactsReport */

/** @param {Finding[]} findings @param {string} file @param {string[]} expected @param {string[]} actual */
function compareProviderIds(findings, file, expected, actual) {
  for (const id of expected) {
    if (!actual.includes(id)) {
      findings.push({ file, line: 1, target: id, reason: 'missing-provider-runtime-id' });
    }
  }
  for (const id of actual) {
    if (!expected.includes(id)) {
      findings.push({ file, line: 1, target: id, reason: 'unknown-provider-runtime-id' });
    }
  }
}

/** @param {Finding[]} findings @param {string} file @param {string[]} expected @param {string[]} actual @param {string} reason */
function compareLocaleCodeSet(findings, file, expected, actual, reason) {
  for (const code of expected) {
    if (!actual.includes(code)) findings.push({ file, line: 1, target: code, reason });
  }
  for (const code of actual) {
    if (!expected.includes(code)) findings.push({ file, line: 1, target: code, reason });
  }
}

/**
 * Validates the code-derived facts against the product documentation. Returns one finding per
 * drifted fact; each finding names the document file a human has to update.
 */
/** @param {string} root @returns {FactsReport} */
export function validateFacts(root) {
  /** @type {Finding[]} */
  const findings = [];

  // Provider pin: the registry list feeds every table that claims to list the coding agents.
  const { union, registry } = readProviderIds(root);
  const registryPath = path.join(root, REGISTRY_FILE);
  if (registry.length === 0) {
    findings.push({ file: registryPath, line: 1, target: '', reason: 'provider-registry-unreadable' });
  }
  if (union.length > 0 && registry.length > 0 && [...union].sort().join(',') !== [...registry].sort().join(',')) {
    findings.push({
      file: registryPath,
      line: 1,
      target: [union.join(','), registry.join(',')].join(' vs '),
      reason: 'provider-union-registry-mismatch',
    });
  }
  if (registry.length > 0) {
    const documents = [
      { file: 'README.md', header: 'Runtime id' },
      { file: 'docs/reference/providers.md', header: 'id' },
      { file: 'docs/user/providers-and-models.md', header: 'Runtime id' },
    ];
    for (const { file, header } of documents) {
      const markdown = readText(root, file);
      if (!markdown) {
        findings.push({ file: path.join(root, file), line: 1, target: '', reason: 'missing-provider-document' });
        continue;
      }
      compareProviderIds(findings, path.join(root, file), registry, tableIdsByHeader(markdown, header));
    }
  }

  // Locale pin: every locale directory has a translation file and a state-table row.
  const locales = readLocaleCodes(root);
  if (locales.length === 0) {
    findings.push({ file: path.join(root, LOCALES_DIR), line: 1, target: '', reason: 'locale-directory-unreadable' });
  }
  const stateTable = readText(root, STATE_TABLE);
  if (!stateTable) {
    findings.push({ file: path.join(root, STATE_TABLE), line: 1, target: '', reason: 'missing-translation-state-table' });
  } else {
    const tableCodes = uniqueMatches(stateTable, /^\|\s*[^|]+\|\s*`([^`]+)`\s*\|/gm);
    compareLocaleCodeSet(findings, path.join(root, STATE_TABLE), locales, tableCodes, 'locale-state-table-drift');
  }
  const expectedTranslations = locales.filter((code) => code !== 'en');
  for (const code of expectedTranslations) {
    const relative = `docs/README.${code}.md`;
    if (!fs.existsSync(path.join(root, relative))) {
      findings.push({ file: path.join(root, relative), line: 1, target: code, reason: 'missing-translation-for-locale' });
    }
  }
  /** @type {string[]} */
  let translationFiles = [];
  try {
    translationFiles = fs.readdirSync(path.join(root, 'docs')).filter((name) => TRANSLATION_FILE_RE.test(name));
  } catch {
    translationFiles = [];
  }
  for (const name of translationFiles) {
    const code = TRANSLATION_FILE_RE.exec(name)?.[1] ?? name;
    if (!expectedTranslations.includes(code)) {
      findings.push({
        file: path.join(root, 'docs', name),
        line: 1,
        target: code,
        reason: 'translation-without-locale',
      });
    }
  }

  // Version pin: the documented /health example carries the package version.
  const version = readPackageVersion(root);
  if (!version) {
    findings.push({ file: path.join(root, 'package.json'), line: 1, target: '', reason: 'package-version-unreadable' });
  } else {
    const diagnostics = readText(root, DIAGNOSTICS_DOC);
    const match = /"version"\s*:\s*"([^"]+)"/.exec(diagnostics);
    if (!diagnostics) {
      findings.push({ file: path.join(root, DIAGNOSTICS_DOC), line: 1, target: '', reason: 'missing-version-document' });
    } else if (!match) {
      findings.push({ file: path.join(root, DIAGNOSTICS_DOC), line: 1, target: '', reason: 'missing-version-fact' });
    } else if (match[1] !== version) {
      findings.push({
        file: path.join(root, DIAGNOSTICS_DOC),
        line: diagnostics.slice(0, match.index).split('\n').length,
        target: match[1],
        reason: `version-mismatch-package-${version}`,
      });
    }
  }

  // Screenshot inventory pin: every PNG is in the manifest and vice versa.
  const manifestFile = path.join(root, MANIFEST_FILE);
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  } catch {
    findings.push({ file: manifestFile, line: 1, target: '', reason: 'manifest-unreadable' });
  }
  if (manifest) {
    const entries = Array.isArray(manifest.screenshots) ? manifest.screenshots : [];
    const listed = entries.map((/** @type {any} */ entry) => String(entry?.file ?? '')).filter(Boolean);
    /** @type {string[]} */
    let files = [];
    try {
      files = fs
        .readdirSync(path.join(root, SHOT_DIR))
        .filter((name) => name.toLowerCase().endsWith('.png'))
        .map((name) => `${SHOT_DIR}/${name}`);
    } catch {
      files = [];
    }
    for (const file of files) {
      if (!listed.includes(file) && !NON_GALLERY_ASSETS.has(file)) {
        findings.push({ file: path.join(root, file), line: 1, target: '', reason: 'screenshot-not-in-manifest' });
      }
    }
    for (const file of listed) {
      if (!fs.existsSync(path.join(root, file))) {
        findings.push({ file: path.join(root, file), line: 1, target: '', reason: 'screenshot-missing-file' });
      }
    }
  }

  // Settings pin: the README sentence and the user guide's table must state the registry's
  // labels, in its order, with its count. `settings-facts.mjs` derives all of it from code.
  findings.push(...validateSettingsDocs(root));

  // Old narrative must not return anywhere in product Markdown.
  for (const file of collectMarkdownFiles(root)) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      for (const forbidden of FORBIDDEN_OLD_NARRATIVE) {
        if (lines[index].includes(forbidden)) {
          findings.push({ file, line: index + 1, target: forbidden, reason: 'forbidden-old-narrative' });
        }
      }
    }
  }

  return { findings, providers: registry.length, locales: locales.length, version };
}

/**
 * Screenshot freshness: a warning (never a failure) when the newest capture is more than 60 days
 * older than the latest git tag. `git` is optional — a shallow CI checkout or a fixture tree with
 * no tags just produces no warning.
 */
/** @param {string} root @returns {string[]} */
export function screenshotFreshnessWarnings(root) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST_FILE), 'utf8'));
    const entries = Array.isArray(manifest.screenshots) ? manifest.screenshots : [];
    const captures = entries.map((/** @type {any} */ entry) => Date.parse(entry?.capturedAt)).filter(Number.isFinite);
    if (captures.length === 0) return [];
    const tagResult = spawnSync('git', ['-C', root, 'describe', '--tags', '--abbrev=0'], { encoding: 'utf8' });
    const tag = tagResult.status === 0 ? tagResult.stdout.trim() : '';
    if (!tag) return [];
    const dateResult = spawnSync('git', ['-C', root, 'log', '-1', '--format=%cI', tag], { encoding: 'utf8' });
    const tagDate = Date.parse(dateResult.stdout.trim());
    if (!Number.isFinite(tagDate)) return [];
    const days = Math.floor((tagDate - Math.max(...captures)) / 86_400_000);
    return days > 60
      ? [`capturedAt is ${days} days older than latest tag ${tag} (threshold 60); recapture per docs/development/docs.md`]
      : [];
  } catch {
    return [];
  }
}
