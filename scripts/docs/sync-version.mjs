#!/usr/bin/env node
/**
 * Keep the documented `/health` version in sync with `package.json`.
 *
 * WHY IT EXISTS. `package.json` is bumped by release-it, while the `/health` JSON example in
 * `docs/admin/diagnostics.md` is a hand-written constant. `npm run docs:check --scope facts`
 * compares the two, so every version bump used to leave the documentation red until a human
 * edited the example. `package.json`'s `version` lifecycle script now runs this synchronizer —
 * `npm version` (which release-it invokes) always executes it, independent of release-it's
 * plugin set — so the example lands in the same `chore(release)` commit. A failure here aborts
 * the release before anything is published, and release-it's `before:npm:release` hook runs
 * `npm run docs:check` as the authoritative gate.
 *
 * The sync is deliberately narrow: it rewrites only the `"version"` value inside the fenced
 * `json` block under the `GET /health` heading. Everything else in the document is untouched,
 * and the facts pin keeps comparing against `package.json`, so the check is not weakened.
 *
 * USAGE
 *   node scripts/docs/sync-version.mjs             # rewrite the example (no-op when current)
 *   node scripts/docs/sync-version.mjs --check     # exit 1 on drift, write nothing
 *   node scripts/docs/sync-version.mjs --root <dir>
 *
 * EXIT CODES
 *   0  the example matches (rewritten or already current)
 *   1  drift in --check mode, or `package.json` / the document cannot be read
 *   2  usage error
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPackageVersion } from './fact-readers.mjs';

const CLI_PATH = fileURLToPath(import.meta.url);
const SCRIPT_DIR = path.dirname(CLI_PATH);
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../..');
export const DIAGNOSTICS_DOC = 'docs/admin/diagnostics.md';

const HEALTH_HEADING_RE = /^##\s+`GET \/health`[^\n]*$/m;
const JSON_FENCE_RE = /^```json[ \t]*$/m;
const VERSION_RE = /("version"\s*:\s*")([^"]*)(")/;

/** @typedef {{ current: string, start: number, end: number }} HealthVersion */
/** @typedef {{ ok: boolean, reason?: string, version?: string, current?: string, changed?: boolean, file?: string }} SyncResult */

/**
 * Locates the version value inside the `/health` example. Returns its character span so the
 * caller can replace exactly that value and nothing else.
 */
/** @param {string} text @returns {HealthVersion} */
export function findHealthVersion(text) {
  const heading = HEALTH_HEADING_RE.exec(text);
  if (!heading) throw new Error('missing `## GET /health` heading');
  const section = text.slice(heading.index + heading[0].length);
  const fence = JSON_FENCE_RE.exec(section);
  if (!fence) throw new Error('missing ```json block under the /health heading');
  const blockStart = heading.index + heading[0].length + fence.index + fence[0].length;
  const closeFence = section.indexOf('```', fence.index + fence[0].length);
  if (closeFence === -1) throw new Error('unterminated ```json block under the /health heading');
  const block = text.slice(blockStart, heading.index + heading[0].length + closeFence);
  const match = VERSION_RE.exec(block);
  if (!match) throw new Error('missing `"version"` field in the /health example');
  const start = blockStart + match.index + match[1].length;
  return { current: match[2], start, end: start + match[2].length };
}

/**
 * Compares the documented `/health` version with `package.json`. In write mode (the default)
 * a drift is repaired in place; `--check` only reports it.
 */
/** @param {string} root @param {{ check?: boolean }} [options] @returns {SyncResult} */
export function syncVersion(root, { check = false } = {}) {
  const version = readPackageVersion(root);
  if (!version) return { ok: false, reason: 'package-version-unreadable' };
  const file = path.join(root, DIAGNOSTICS_DOC);
  /** @type {string} */
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, reason: `unreadable ${DIAGNOSTICS_DOC}` };
  }
  /** @type {HealthVersion} */
  let target;
  try {
    target = findHealthVersion(text);
  } catch (error) {
    return { ok: false, reason: `${DIAGNOSTICS_DOC}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const changed = target.current !== version;
  if (changed && !check) {
    fs.writeFileSync(file, text.slice(0, target.start) + version + text.slice(target.end));
  }
  return { ok: true, version, current: target.current, changed, file: DIAGNOSTICS_DOC };
}

/** @param {string[]} argv @returns {{ root: string, check: boolean }} */
function parseArgs(argv) {
  /** @type {{ root: string, check: boolean }} */
  const options = { root: REPO_ROOT, check: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') options.check = true;
    else if (arg === '--root') options.root = path.resolve(argv[(index += 1)] ?? '');
    else if (arg === '--help' || arg === '-h') {
      process.stdout.write('usage: node scripts/docs/sync-version.mjs [--check] [--root <dir>]\n');
      process.exit(0);
    } else {
      process.stderr.write(`sync-version: unknown argument: ${arg}\n`);
      process.exit(2);
    }
  }
  if (!fs.existsSync(options.root) || !fs.statSync(options.root).isDirectory()) {
    process.stderr.write(`sync-version: root is not a directory: ${options.root}\n`);
    process.exit(2);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = syncVersion(options.root, { check: options.check });
  if (!result.ok) {
    process.stderr.write(`sync-version: ${result.reason}\n`);
    process.exit(1);
  }
  const { version, current, changed, file } = result;
  if (!changed) {
    process.stdout.write(`sync-version: ok (${file} already at ${version})\n`);
    process.exit(0);
  }
  if (options.check) {
    process.stderr.write(`sync-version: ${file}: version ${current} != package.json ${version} (run node scripts/docs/sync-version.mjs)\n`);
    process.exit(1);
  }
  process.stdout.write(`sync-version: ${file} ${current} -> ${version}\n`);
  process.exit(0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === CLI_PATH) {
  main();
}
