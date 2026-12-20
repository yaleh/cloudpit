/**
 * The settings-section documentation pin (part of `docs-check --scope facts`).
 *
 * WHY IT EXISTS. The README's "Settings has N sections" sentence and the user guide's
 * settings table restate a list the code owns. The registry was reordered by
 * `gap-settings-tab-reorder-layout`; a doc copy that keeps the old order — or drops a
 * section, or invents one — reads as product truth while the sidebar says otherwise.
 *
 * EVERY EXPECTATION IS DERIVED. The ids, labels, order and row count come from
 * `SETTINGS_MAIN_TABS` through `readSettingsTabs`; this module stores no list of tabs.
 * A tree without the registry file (a docs-check fixture) yields no findings: there is
 * no code fact to compare against, so nothing is asserted rather than guessing.
 */

import path from 'node:path';

import { readSettingsTabs, readText } from './fact-readers.mjs';

const README_FILE = 'README.md';
const USER_DOC_FILE = 'docs/user/settings-and-diagnostics.md';

/** @typedef {{ file: string, line: number, target: string, reason: string }} SettingsFinding */

/** @param {string} markdown @param {number} index @returns {number} */
function lineAt(markdown, index) {
  return markdown.slice(0, index).split('\n').length;
}

/**
 * The labels the README sentence after `Settings has N sections:` lists, in written order.
 * @param {string} readme
 * @returns {{ count: number | null, labels: string[] | null, line: number } | null}
 */
function readmeList(readme) {
  const match = /^Settings has (\d+) sections:/m.exec(readme);
  if (match === null) return null;
  const block = readme.slice(match.index);
  const end = block.indexOf('.\n');
  const listText = (end === -1 ? block : block.slice(0, end)).slice(match[0].length);
  const labels = listText.split(/,\s*|\s+and\s+/).map((label) => label.trim()).filter(Boolean);
  return { count: Number(match[1]), labels, line: lineAt(readme, match.index) };
}

/**
 * The first-column labels of the guide's settings table, in row order. The header and the
 * `| --- | --- |` separator are skipped; bold markup is stripped.
 * @param {string} markdown
 * @returns {Array<{ label: string, line: number }> | null}
 */
function docTableRows(markdown) {
  const rows = [];
  let inTable = false;
  let headerSeen = false;
  let offset = 0;
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('|')) {
      if (inTable && rows.length > 0) break;
      offset += rawLine.length + 1;
      continue;
    }
    inTable = true;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (!headerSeen) {
      headerSeen = true;
      offset += rawLine.length + 1;
      continue;
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) {
      offset += rawLine.length + 1;
      continue;
    }
    const label = (cells[0] ?? '').replace(/^\*\*|\*\*$/g, '').trim();
    if (label.length > 0) rows.push({ label, line: lineAt(markdown, offset) });
    offset += rawLine.length + 1;
  }
  return rows.length > 0 ? rows : null;
}

/**
 * Compares both restatements to the registry and returns one finding per drift.
 * @param {string} root
 * @returns {SettingsFinding[]}
 */
export function validateSettingsDocs(root) {
  const tabs = readSettingsTabs(root);
  if (tabs.length === 0) return [];
  const expected = tabs.map((tab) => tab.label);
  /** @type {SettingsFinding[]} */
  const findings = [];

  const readme = readText(root, README_FILE);
  const readmePath = path.join(root, README_FILE);
  if (!readme) {
    findings.push({ file: readmePath, line: 1, target: '', reason: 'settings-readme-missing' });
  } else {
    const list = readmeList(readme);
    if (list === null) {
      findings.push({ file: readmePath, line: 1, target: '', reason: 'settings-readme-sentence-missing' });
    } else {
      if (list.count !== expected.length) {
        findings.push({
          file: readmePath,
          line: list.line,
          target: `${list.count} != ${expected.length}`,
          reason: 'settings-readme-count-drift',
        });
      }
      const labels = list.labels ?? [];
      const mismatch = expected.findIndex((label, index) => labels[index] !== label);
      if (mismatch !== -1 || labels.length !== expected.length) {
        const index = mismatch === -1 ? Math.min(labels.length, expected.length - 1) : mismatch;
        findings.push({
          file: readmePath,
          line: list.line,
          target: `${JSON.stringify(labels[index] ?? null)} != ${JSON.stringify(expected[index])}`,
          reason: 'settings-readme-order-drift',
        });
      }
    }
  }

  const guide = readText(root, USER_DOC_FILE);
  const guidePath = path.join(root, USER_DOC_FILE);
  if (!guide) {
    findings.push({ file: guidePath, line: 1, target: '', reason: 'settings-doc-missing' });
  } else {
    const rows = docTableRows(guide);
    if (rows === null) {
      findings.push({ file: guidePath, line: 1, target: '', reason: 'settings-doc-table-missing' });
    } else {
      if (rows.length !== expected.length) {
        findings.push({
          file: guidePath,
          line: rows[0].line,
          target: `${rows.length} != ${expected.length}`,
          reason: 'settings-doc-row-count-drift',
        });
      }
      const mismatch = expected.findIndex((label, index) => rows[index]?.label !== label);
      if (mismatch !== -1 || rows.length !== expected.length) {
        const index = mismatch === -1 ? Math.min(rows.length, expected.length - 1) : mismatch;
        findings.push({
          file: guidePath,
          line: rows[index]?.line ?? 1,
          target: `${JSON.stringify(rows[index]?.label ?? null)} != ${JSON.stringify(expected[index])}`,
          reason: 'settings-doc-label-drift',
        });
      }
    }
  }

  return findings;
}
