#!/usr/bin/env node
/**
 * The documentation checker CLI: `npm run docs:check`.
 *
 * SCOPES
 *   links       every relative link in product Markdown resolves (internal records excluded)
 *   images      every relative image resolves to a non-empty PNG with a readable header
 *   facts       code-derived pins: provider registry keys, locale directories, package version,
 *               screenshot inventory, and forbidden old-narrative text; each drift names the file
 *   i18n        every README translation matches the English README's shape
 *   screenshots manifest entries, PNG files, readings and gallery (plus a >60-day freshness warning)
 *   readme      the root README's 13-section contract and code-derived facts
 *
 * USAGE
 *   node scripts/docs-check.mjs [--scope links|images|facts|i18n|screenshots|readme|all]
 *                               [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --self-test
 *
 * EXIT CODES
 *   0  no findings (or every self-test arm behaved)
 *   1  findings (each one names the file, line and target; printed to stdout and stderr)
 *   2  usage error (missing/unknown --scope, unreadable root)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectMarkdownFiles, resolveTarget, runImages } from './docs/images.mjs';
import { runLinks, validateReadme } from './docs/links.mjs';
import { screenshotFreshnessWarnings, validateFacts } from './docs/facts.mjs';
import { validateI18n } from './docs/i18n.mjs';
import { SCREENSHOT_SLUGS, validateScreenshots } from './docs/manifest.mjs';
import { runSelfTest } from './docs/selftest.mjs';

const CLI_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(CLI_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const SCOPES = ['links', 'images', 'facts', 'i18n', 'screenshots', 'readme'];

export { runLinks };

/** @typedef {{ file: string, line?: number, target?: string, reason: string }} Finding */

/** @param {string} root @param {string} file */
function relativePath(root, file) {
  return path.relative(root, file).split(path.sep).join('/') || file;
}

/** @param {string} root @param {Finding} finding */
function findingLine(root, finding) {
  const target = finding.target ? ` ${finding.target}` : '';
  return `${relativePath(root, finding.file)}:${finding.line ?? 1}: ${finding.reason}${target}`;
}

/** Findings go to BOTH streams: humans read stderr, older tests read stdout. */
/** @param {string} line */
function writeFinding(line) {
  process.stdout.write(`${line}\n`);
  process.stderr.write(`${line}\n`);
}

/** @param {string} scope @param {string} root */
function runScope(scope, root) {
  if (scope === 'links') {
    const findings = runLinks(root);
    return {
      ok: findings.length === 0,
      lines: findings.map((finding) => findingLine(root, finding)),
      summary: `docs-check links: ok (${collectMarkdownFiles(root).length} markdown files)`,
      data: { scope, root, findings },
    };
  }
  if (scope === 'images') {
    const findings = runImages(root);
    return {
      ok: findings.length === 0,
      lines: findings.map((finding) => findingLine(root, finding)),
      summary: `docs-check images: ok (${collectMarkdownFiles(root).length} markdown files)`,
      data: { scope, root, findings },
    };
  }
  if (scope === 'facts') {
    const report = validateFacts(root);
    return {
      ok: report.findings.length === 0,
      lines: report.findings.map((finding) => findingLine(root, finding)),
      summary: `docs-check facts: ok (${report.providers} providers, ${report.locales} locales, package v${report.version})`,
      data: { scope, root, ...report },
    };
  }
  if (scope === 'i18n') {
    const report = validateI18n(root);
    return {
      ok: report.problems.length === 0,
      lines: report.problems,
      summary: `docs-check i18n: ok (${report.languages} translations, ${report.headings} headings, ${report.images} images, ${report.links} links)`,
      data: { scope, root, ...report },
    };
  }
  if (scope === 'screenshots') {
    const problems = validateScreenshots(root);
    const warnings = screenshotFreshnessWarnings(root).map(
      (warning) => `docs-check screenshots: warning: ${warning}`,
    );
    return {
      ok: problems.length === 0,
      lines: problems.map((problem) => `docs/screenshots/manifest.json: ${problem}`),
      warnings,
      summary: `docs-check screenshots: ok (${SCREENSHOT_SLUGS.length} entries, files, readings and gallery)`,
      data: { scope, root, problems, warnings },
    };
  }
  const report = validateReadme(root);
  return {
    ok: report.problems.length === 0,
    lines: report.problems,
    summary: `docs-check readme: ok (${report.sections} sections, ${report.providers} providers, ${report.settings} settings sections, ${report.surfaces} workspace tabs, ${report.images} images, ${report.links} links)`,
    data: { scope, root, ...report },
  };
}

/** @param {string[]} argv @returns {{ root: string, scope: string, json: boolean, selfTest: boolean }} */
function parseArgs(argv) {
  /** @type {{ root: string, scope: string, json: boolean, selfTest: boolean }} */
  const options = { root: REPO_ROOT, scope: 'all', json: false, selfTest: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--scope') {
      const scope = argv[(index += 1)] ?? '';
      if (scope !== 'all' && !SCOPES.includes(scope)) {
        process.stderr.write(`docs-check: unknown --scope: ${scope}\n`);
        process.exit(2);
      }
      options.scope = scope;
    } else if (arg === '--root') options.root = path.resolve(argv[(index += 1)] ?? '');
    else if (arg === '--json') options.json = true;
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write(`usage: node scripts/docs-check.mjs --scope ${SCOPES.join('|')}|all [--root <dir>] [--json]\n`);
      process.stdout.write('       node scripts/docs-check.mjs --self-test\n');
      process.exit(0);
    } else {
      process.stderr.write(`docs-check: unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  if (!fs.existsSync(options.root) || !fs.statSync(options.root).isDirectory()) {
    process.stderr.write(`docs-check: root is not a directory: ${options.root}\n`);
    process.exit(2);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.selfTest) process.exit(runSelfTest(CLI_PATH));
  const scopes = options.scope === 'all' ? SCOPES : [options.scope];
  const results = scopes.map((scope) => runScope(scope, options.root));
  if (options.json) {
    const payload = options.scope === 'all' ? { scope: 'all', root: options.root, results: results.map((result) => result.data) } : results[0].data;
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    for (const result of results) {
      for (const warning of result.warnings ?? []) process.stderr.write(`${warning}\n`);
      for (const line of result.lines) writeFinding(line);
      if (result.ok) {
        process.stdout.write(`${result.summary}\n`);
        for (const warning of result.warnings ?? []) process.stdout.write(`${warning}\n`);
      } else if (options.scope === 'all') {
        writeFinding(`docs-check ${result.data.scope}: failed (${result.lines.length} finding(s))`);
      }
    }
  }
  process.exit(results.every((result) => result.ok) ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === CLI_PATH) {
  main();
}

export { resolveTarget };
