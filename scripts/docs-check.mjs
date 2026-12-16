#!/usr/bin/env node
/**
 * The documentation checker skeleton: relative links, image files, and a self-test.
 *
 * WHY IT EXISTS. The README grew a set of absolute image URLs and dead relative links that no
 * mechanical check ever saw. This script is the seam the docs tasks extend: `--scope links` and
 * `--scope images` today, with facts/i18n/screenshots scopes landing in `docs-check-ci`.
 *
 * USAGE
 *   node scripts/docs-check.mjs --scope links       [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --scope images      [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --scope screenshots [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --scope readme      [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --scope i18n        [--root <dir>] [--json]
 *   node scripts/docs-check.mjs --self-test
 *
 * The readme scope validates the root README against `scripts/docs/links.mjs`: the 13-section
 * layout, the provider table read from the registry, the settings and workspace lists read from
 * their tab strips, relative links and images that resolve, and no old-narrative or drift-prone
 * commit/file counts.
 *
 * The i18n scope validates the seven `docs/README.<lang>.md` translations against that README's
 * shape — heading levels, image references, relative links, language switcher, provider table and
 * sync banner — via `scripts/docs/i18n.mjs`. It pins the structure, never the translated words.
 *
 * The screenshots scope validates `docs/screenshots/manifest.json` against the PNG files and the
 * gallery in `docs/user/screenshots.md`: sixteen entries, every required field, every file a PNG
 * whose header matches the recorded viewport, distinct SHA-256 per screenshot, recorded browser
 * readings that agree with the entry, no forbidden visible text, and every image referenced by
 * the gallery. Its contract lives in `scripts/docs/manifest.mjs`.
 * EXIT CODES
 *   0  no findings (or every self-test arm behaved)
 *   1  findings (each one names the file, line and target)
 *   2  usage error (missing/unknown --scope, unreadable root)
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { isExternalTarget, listMarkdownReferences, readPngHeader } from './docs/images.mjs';
import { LANGUAGES, validateI18n } from './docs/i18n.mjs';
import { collectMarkdownFiles, resolveTarget, runLinks, validateReadme } from './docs/links.mjs';
import { validateScreenshots } from './docs/manifest.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

/**
 * @typedef {{ file: string, line: number, target: string, reason: string }} Finding
 * @typedef {{ root: string, scope: 'links' | 'images' | 'screenshots' | 'readme' | 'i18n' | 'self-test', json: boolean }} Options
 */

export { runLinks };

/** @param {string} root @returns {Finding[]} */
export function runImages(root) {
  /** @type {Finding[]} */
  const findings = [];
  for (const filePath of collectMarkdownFiles(root)) {
    const markdown = fs.readFileSync(filePath, 'utf8');
    for (const reference of listMarkdownReferences(markdown)) {
      if (!reference.image || isExternalTarget(reference.target)) continue;
      const resolved = resolveTarget(root, filePath, reference.target);
      if (!fs.existsSync(resolved)) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: 'missing-image-file' });
        continue;
      }
      if (!resolved.toLowerCase().endsWith('.png')) continue;
      const header = readPngHeader(fs.readFileSync(resolved));
      if (header === null) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: 'not-a-png' });
      } else if (header.width === 0 || header.height === 0 || header.bytes === 0) {
        findings.push({ file: filePath, line: reference.line, target: reference.target, reason: `empty-png:${header.width}x${header.height}` });
      }
    }
  }
  return findings;
}

/** A 1x1 transparent PNG, enough for the good fixture's image arm. */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Runs this script as a child process so the self-test checks REAL exit codes. */
/** @param {string[]} args @returns {{ status: number | null, stdout: string, stderr: string }} */
function runSelf(args) {
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), ...args], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/** Writes a minimal English README plus seven translations for the i18n self-test arms. */
/** @param {string} dir @param {{ dropHeadingIn?: string, dropImageIn?: string }} [options] */
function writeI18nTree(dir, { dropHeadingIn = '', dropImageIn = '' } = {}) {
  fs.mkdirSync(path.join(dir, 'docs', 'screenshots'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs', 'screenshots', 'shot.png'), ONE_PIXEL_PNG);
  fs.writeFileSync(path.join(dir, 'docs', 'guide.md'), '# Guide\n');
  const switcher = LANGUAGES.map((language) => `<a href="./docs/README.${language}.md">${language}</a>`).join(' · ');
  const english = [
    '<div align="center">',
    '  <h1>Cloudpit</h1>',
    `  <p>${switcher}</p>`,
    '</div>',
    '',
    '## Hero screenshot',
    '',
    '<img src="docs/screenshots/shot.png" alt="shot">',
    '',
    '## Supported agents',
    '',
    '| Agent | Runtime id |',
    '| --- | --- |',
    '| Claude | `claude` |',
    '',
    'See [guide](docs/guide.md).',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'README.md'), english);
  for (const language of LANGUAGES) {
    const others = [
      '<a href="../README.md">English</a>',
      ...LANGUAGES.filter((other) => other !== language).map((other) => `<a href="./README.${other}.md">${other}</a>`),
    ].join(' · ');
    const headings = language === dropHeadingIn ? ['## Supported agents'] : ['## Hero screenshot', '## Supported agents'];
    const translation = [
      '<!-- cloudpit-translation-banner -->',
      '> **Translation of the [English README](../README.md).** `source-commit: 9d70b0b4878fa2b48e5097cdfcd17cf1b3e940e6` · `source-date: 2026-12-16`',
      '',
      '<div align="center">',
      '  <h1>Cloudpit</h1>',
      `  <p>${others}</p>`,
      '</div>',
      '',
      headings[0],
      '',
      ...(language === dropImageIn ? [] : ['<img src="./screenshots/shot.png" alt="shot">', '']),
      ...(headings.length > 1 ? [headings[1], ''] : []),
      '| Agent | Runtime id |',
      '| --- | --- |',
      '| Claude | `claude` |',
      '',
      'See [guide](./guide.md).',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(dir, 'docs', `README.${language}.md`), translation);
  }
}

/** Writes the three fixture trees the self-test drives, and reports each arm. */
function runSelfTest() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-selftest-'));
  /** @type {string[]} */
  const failures = [];
  try {
    for (const fixture of ['good', 'bad-link', 'bad-image', 'i18n-good', 'i18n-heading', 'i18n-image']) {
      fs.mkdirSync(path.join(root, fixture, 'docs'), { recursive: true });
    }
    writeI18nTree(path.join(root, 'i18n-good'));
    writeI18nTree(path.join(root, 'i18n-heading'), { dropHeadingIn: 'de' });
    writeI18nTree(path.join(root, 'i18n-image'), { dropImageIn: 'ja' });
    fs.writeFileSync(path.join(root, 'good', 'docs', 'readme.md'), '# Readme\n');
    fs.writeFileSync(path.join(root, 'good', 'docs', 'shot.png'), ONE_PIXEL_PNG);
    fs.writeFileSync(
      path.join(root, 'good', 'docs', 'guide.md'),
      '# Guide\n\nSee [readme](./readme.md) and ![shot](./shot.png).\n',
    );
    fs.writeFileSync(path.join(root, 'bad-link', 'docs', 'guide.md'), '# Guide\n\nSee [gone](./missing.md).\n');
    fs.writeFileSync(path.join(root, 'bad-image', 'docs', 'guide.md'), '# Guide\n\n![gone](./missing.png)\n');

    /** @type {Array<{ name: string, args: string[], want: number, includes: string }>} */
    const arms = [
      { name: 'links-good', args: ['--scope', 'links', '--root', path.join(root, 'good')], want: 0, includes: '' },
      { name: 'images-good', args: ['--scope', 'images', '--root', path.join(root, 'good')], want: 0, includes: '' },
      { name: 'links-bad', args: ['--scope', 'links', '--root', path.join(root, 'bad-link')], want: 1, includes: 'missing.md' },
      { name: 'images-bad', args: ['--scope', 'images', '--root', path.join(root, 'bad-image')], want: 1, includes: 'missing.png' },
      { name: 'i18n-good', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-good')], want: 0, includes: '' },
      { name: 'i18n-heading-bad', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-heading')], want: 1, includes: 'heading-level' },
      { name: 'i18n-image-bad', args: ['--scope', 'i18n', '--root', path.join(root, 'i18n-image')], want: 1, includes: 'image references' },
    ];
    for (const arm of arms) {
      const result = runSelf(arm.args);
      const combined = `${result.stdout}${result.stderr}`;
      if (result.status !== arm.want || !combined.includes(arm.includes)) {
        failures.push(`${arm.name}: exit ${result.status}, expected ${arm.want} mentioning ${JSON.stringify(arm.includes)}`);
      }
      process.stdout.write(`self-test ${arm.name}: exit ${result.status} (expected ${arm.want})\n`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    for (const failure of failures) process.stderr.write(`docs-check: self-test failed: ${failure}\n`);
    return 1;
  }
  process.stdout.write('self-test: ok (good/links/images/i18n accepted; bad-link and bad-image rejected; i18n missing-heading and missing-image rejected)\n');
  return 0;
}

/** @param {string[]} argv @returns {Options} */
function parseArgs(argv) {
  /** @type {Options} */
  const options = { root: REPO_ROOT, scope: 'links', json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--scope') {
      const scope = argv[index += 1] ?? '';
      if (scope !== 'links' && scope !== 'images' && scope !== 'screenshots' && scope !== 'readme' && scope !== 'i18n' && scope !== 'self-test') {
        process.stderr.write(`docs-check: unknown --scope: ${scope}\n`);
        process.exit(2);
      }
      options.scope = scope;
    } else if (arg === '--root') options.root = path.resolve(argv[index += 1] ?? '');
    else if (arg === '--json') options.json = true;
    else if (arg === '--self-test') options.scope = 'self-test';
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('usage: node scripts/docs-check.mjs --scope links|images|screenshots|readme|i18n|self-test [--root <dir>] [--json]\n');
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
  if (options.scope === 'self-test') process.exit(runSelfTest());
  if (options.scope === 'readme') {
    const report = validateReadme(options.root);
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ scope: 'readme', root: options.root, ...report }, null, 2)}\n`);
    } else if (report.problems.length === 0) {
      process.stdout.write(
        `docs-check readme: ok (${report.sections} sections, ${report.providers} providers, ${report.settings} settings sections, ${report.surfaces} workspace tabs, ${report.images} images, ${report.links} links)\n`,
      );
    } else {
      for (const problem of report.problems) process.stdout.write(`${problem}\n`);
    }
    process.exit(report.problems.length === 0 ? 0 : 1);
  }
  if (options.scope === 'i18n') {
    const report = validateI18n(options.root);
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ scope: 'i18n', root: options.root, ...report }, null, 2)}\n`);
    } else if (report.problems.length === 0) {
      process.stdout.write(
        `docs-check i18n: ok (${report.languages} translations, ${report.headings} headings, ${report.images} images, ${report.links} links)\n`,
      );
    } else {
      for (const problem of report.problems) process.stdout.write(`${problem}\n`);
    }
    process.exit(report.problems.length === 0 ? 0 : 1);
  }
  if (options.scope === 'screenshots') {
    const problems = validateScreenshots(options.root);
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ scope: 'screenshots', root: options.root, problems }, null, 2)}\n`);
    } else if (problems.length === 0) {
      process.stdout.write('docs-check screenshots: ok (16 entries, files, readings and gallery)\n');
    } else {
      for (const problem of problems) process.stdout.write(`${problem}\n`);
    }
    process.exit(problems.length === 0 ? 0 : 1);
  }
  const findings = options.scope === 'links' ? runLinks(options.root) : runImages(options.root);
  if (options.json) {
    process.stdout.write(`${JSON.stringify({ scope: options.scope, root: options.root, findings }, null, 2)}\n`);
  } else if (findings.length === 0) {
    process.stdout.write(`docs-check ${options.scope}: ok (${collectMarkdownFiles(options.root).length} markdown files)\n`);
  } else {
    for (const finding of findings) {
      process.stdout.write(`${path.relative(options.root, finding.file)}:${finding.line}: ${finding.reason} ${finding.target}\n`);
    }
  }
  process.exit(findings.length === 0 ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
